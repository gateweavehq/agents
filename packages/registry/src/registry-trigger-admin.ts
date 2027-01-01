import {
	registryRowId as id,
	type MailIngressPin,
	mailIngressPin,
	type ReviewSetupPlan,
	reviewSetupPlan,
	TRACK_KEY_VARIABLE,
	type TrackTriagePlan,
	type TrackWorkPlan,
	type Trigger,
	type TriggerEntry,
	type TriggerInput,
	type TriggerPatch,
	type TriggerRefusal,
	type TriggerTarget,
	trackTriagePlan,
	trackWorkPlan,
	triggerInput,
	triggerPatch,
	triggerSecret,
	triggerTarget,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { secretPlace } from "./environment";
import { requestId, setterName } from "./inline-checks";
import {
	type PullRequestReviewSetupMade,
	setUpPullRequestReview,
} from "./pull-request-review-setup";
import type { Sealer } from "./secrets";
import type { Db } from "./state";
import { setUpTrackTriage, type TrackTriageMade } from "./track-triage";
import { setUpTrackWork, type TrackWorkMade } from "./track-work";
import {
	deleteTrigger,
	insertTrigger,
	listTriggers,
	newTriggerSecret,
	replaceSecret,
	secretStartOf,
	triggerOfForm,
	triggerPlace,
	triggerRow,
	updateTrigger,
} from "./triggers";
import { refused } from "./turn-refusals";

/** The key a form sends, checked. None from an older page or an API caller. */
function formKeyOf(formKey: string | undefined): string | undefined {
	return formKey === undefined ? undefined : zodParse(requestId, formKey);
}

type Write = <T>(fn: () => T) => T;
type SealerOf = () => Promise<Sealer | { unavailable: string }>;
type ScheduleAlarm = () => Promise<void>;

/** A trigger's id and secret for a setup: the sender's when Track made them, else new ones. */
export interface ConnectedTrigger {
	triggerId: string;
	/** The webhook's secret, as Track made it, which the trigger checks deliveries with. */
	webhookSecret: string;
}

function triggerOf(connected?: ConnectedTrigger): { triggerId: string; secret: string } {
	if (!connected) return { triggerId: crypto.randomUUID(), secret: newTriggerSecret() };
	return {
		triggerId: zodParse(id, connected.triggerId),
		secret: zodParse(triggerSecret, connected.webhookSecret),
	};
}

/** The trigger administration RPC area of one registry. */
export class RegistryTriggerAdmin {
	readonly #db: Db;
	readonly #write: Write;
	readonly #sealerOf: SealerOf;
	readonly #scheduleAlarm: ScheduleAlarm;

	constructor({
		db,
		write,
		sealerOf,
		scheduleAlarm,
	}: {
		db: Db;
		write: Write;
		sealerOf: SealerOf;
		scheduleAlarm: ScheduleAlarm;
	}) {
		this.#db = db;
		this.#write = write;
		this.#sealerOf = sealerOf;
		this.#scheduleAlarm = scheduleAlarm;
	}

	/** The workspace's triggers with their latest deliveries; with `target`, one agent's or team's. */
	listTriggers(target?: TriggerTarget): TriggerEntry[] {
		const parsed = target === undefined ? undefined : zodParse(triggerTarget, target);
		return listTriggers(this.#db, parsed);
	}

	/**
	 * Sets up Track triage in one write (`./track-triage.ts`): the agent with its instructions,
	 * an environment set holding the Track agent member's key, sealed, Track's MCP server, and a
	 * trigger for new issues. The trigger's own secret is not handed back: Track signs with a
	 * secret it makes, which takes its place with `replaceTriggerSecret`.
	 */
	async setUpTrackTriage(
		input: TrackTriagePlan,
		createdBy: string,
		setBy: string,
		connected?: ConnectedTrigger,
	): Promise<TrackTriageMade | TriggerRefusal> {
		const { agentKey, ...plan } = zodParse(trackTriagePlan, input);
		const member = zodParse(id, createdBy);
		const by = zodParse(setterName, setBy);
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return refused(sealer.unavailable);
		const envSetId = crypto.randomUUID();
		const { triggerId, secret } = triggerOf(connected);
		const [sealedKey, sealedSecret] = await Promise.all([
			sealer.seal(secretPlace(envSetId, TRACK_KEY_VARIABLE), agentKey),
			sealer.seal(triggerPlace(triggerId), secret),
		]);
		const made = this.#write(() =>
			setUpTrackTriage(
				this.#db,
				{
					...plan,
					envSetId,
					sealedKey,
					triggerId,
					sealedSecret,
					secretStart: secretStartOf(secret),
					createdBy: member,
					setBy: by,
				},
				Date.now(),
			),
		);
		return "refused" in made ? refused(made.refused) : made;
	}

	/**
	 * Sets up an agent that works on the Track issues assigned to its agent member (see
	 * `./track-work.ts`), sealing the member's key and the trigger's secret first, as triage does.
	 */
	async setUpTrackWork(
		input: TrackWorkPlan,
		createdBy: string,
		setBy: string,
		connected?: ConnectedTrigger,
	): Promise<TrackWorkMade | TriggerRefusal> {
		const { agentKey, ...plan } = zodParse(trackWorkPlan, input);
		const member = zodParse(id, createdBy);
		const by = zodParse(setterName, setBy);
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return refused(sealer.unavailable);
		const envSetId = crypto.randomUUID();
		const { triggerId, secret } = triggerOf(connected);
		const [sealedKey, sealedSecret] = await Promise.all([
			sealer.seal(secretPlace(envSetId, TRACK_KEY_VARIABLE), agentKey),
			sealer.seal(triggerPlace(triggerId), secret),
		]);
		const made = this.#write(() =>
			setUpTrackWork(
				this.#db,
				{
					...plan,
					envSetId,
					sealedKey,
					triggerId,
					sealedSecret,
					secretStart: secretStartOf(secret),
					createdBy: member,
					setBy: by,
				},
				Date.now(),
			),
		);
		return "refused" in made ? refused(made.refused) : made;
	}

	/**
	 * Sets up the ready-made pull request reviewer in one write (`./pull-request-review-setup.ts`).
	 * It needs no sealed secret: the trigger is internal and the provider key stays where every agent's does.
	 */
	setUpPullRequestReview(
		input: ReviewSetupPlan,
		createdBy: string,
	): PullRequestReviewSetupMade | TriggerRefusal {
		const plan = zodParse(reviewSetupPlan, input);
		const member = zodParse(id, createdBy);
		const made = this.#write(() =>
			setUpPullRequestReview(this.#db, { ...plan, createdBy: member }, Date.now()),
		);
		return "refused" in made ? refused(made.refused) : made;
	}

	/** Adds a webhook trigger, and hands back its secret, which is not shown again. */
	async createTrigger(
		input: TriggerInput,
		createdBy: string,
		// Internal opt-in. The ordinary web form never supplies a pin.
		mailIngress?: MailIngressPin,
		formKey?: string,
	): Promise<{ trigger: Trigger; secret: string; repeated?: true } | TriggerRefusal> {
		const data = zodParse(triggerInput, input);
		if (data.pullRequest) {
			return refused("A pull request trigger is made with createReviewTrigger: it has no secret");
		}
		if (data.schedule !== null) {
			return refused("A scheduled trigger is made with createScheduledTrigger: it has no secret");
		}
		const pin = v.safeParse(v.optional(mailIngressPin), mailIngress);
		if (!pin.success) return refused("The Mail receiver needs a valid source pin and cutoff");
		const member = zodParse(id, createdBy);
		const form = formKeyOf(formKey);
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return refused(sealer.unavailable);
		const triggerId = crypto.randomUUID();
		const secret = newTriggerSecret();
		const sealed = await sealer.seal(triggerPlace(triggerId), secret);
		const made = this.#once(member, form, () =>
			insertTrigger(
				this.#db,
				{
					id: triggerId,
					...data,
					...(pin.output && { mailIngress: pin.output }),
					sealed,
					secretStart: secretStartOf(secret),
					createdBy: member,
					formKey: form,
				},
				Date.now(),
			),
		);
		if ("refused" in made) return refused(made.refused);
		await this.#scheduleAlarm();
		// The first answer showed the secret, and no later one does.
		if (made.repeated) return { trigger: made.trigger, secret: "", repeated: true };
		return { trigger: made.trigger, secret };
	}

	/**
	 * Adds a trigger unless this filled form already made one. Looked up and added in one write,
	 * so of two at once the second finds the first's, at the cap too.
	 */
	#once(
		createdBy: string,
		formKey: string | undefined,
		add: () => Trigger | { refused: string },
	): { trigger: Trigger; repeated?: true } | { refused: string } {
		return this.#write(() => {
			const earlier = formKey && triggerOfForm(this.#db, createdBy, formKey);
			if (earlier) return { trigger: earlier, repeated: true as const };
			const made = add();
			return "refused" in made ? made : { trigger: made };
		});
	}

	/**
	 * Adds a scheduled trigger. It takes no webhooks, so no secret is made, sealed or handed back,
	 * and the sealing key need not be set up.
	 */
	async createScheduledTrigger(
		input: Omit<TriggerInput, "pullRequest">,
		createdBy: string,
		formKey?: string,
	): Promise<{ trigger: Trigger; repeated?: true } | TriggerRefusal> {
		const data = zodParse(triggerInput, { ...input, pullRequest: false });
		if (data.schedule === null) return refused("A scheduled trigger needs a schedule");
		const member = zodParse(id, createdBy);
		const form = formKeyOf(formKey);
		const made = this.#once(member, form, () =>
			insertTrigger(
				this.#db,
				{
					id: crypto.randomUUID(),
					...data,
					sealed: "",
					secretStart: "",
					createdBy: member,
					formKey: form,
				},
				Date.now(),
			),
		);
		if ("refused" in made) return refused(made.refused);
		await this.#scheduleAlarm();
		return made;
	}

	/**
	 * Adds a trigger that starts a review of each pull request the workspace's agents opened. It has
	 * no URL and nothing to sign with, so it has no secret: none is made, sealed or handed back, and
	 * the sealing key need not be set up. Its name, prompt, limits and target are as a webhook's.
	 */
	async createReviewTrigger(
		input: Omit<TriggerInput, "pullRequest">,
		createdBy: string,
		formKey?: string,
	): Promise<{ trigger: Trigger; repeated?: true } | TriggerRefusal> {
		const data = zodParse(triggerInput, { ...input, pullRequest: true });
		const member = zodParse(id, createdBy);
		const form = formKeyOf(formKey);
		const made = this.#once(member, form, () =>
			insertTrigger(
				this.#db,
				{
					id: crypto.randomUUID(),
					...data,
					sealed: "",
					secretStart: "",
					createdBy: member,
					formKey: form,
				},
				Date.now(),
			),
		);
		if ("refused" in made) return refused(made.refused);
		await this.#scheduleAlarm();
		return made;
	}

	/**
	 * Renames, rewords, limits, reschedules, pauses or resumes a trigger. Null when there is no such
	 * trigger.
	 */
	async updateTrigger(triggerId: string, patch: TriggerPatch): Promise<Trigger | null> {
		const trigger = zodParse(id, triggerId);
		const data = zodParse(triggerPatch, patch);
		const updated = this.#write(() => updateTrigger(this.#db, trigger, data, Date.now()));
		await this.#scheduleAlarm();
		return updated;
	}

	/** Deletes a trigger and its deliveries. Its conversations and runs stay. */
	deleteTrigger(triggerId: string): boolean {
		return this.#write(() => deleteTrigger(this.#db, zodParse(id, triggerId)));
	}

	/**
	 * Gives a trigger a new secret: one made here, or the sender's own, pasted. Deliveries signed
	 * with the old one are refused from then on. Null when there is no such trigger.
	 */
	async replaceTriggerSecret(
		triggerId: string,
		secret?: string,
	): Promise<{ trigger: Trigger; secret: string } | TriggerRefusal | null> {
		const trigger = zodParse(id, triggerId);
		const next = secret === undefined ? newTriggerSecret() : zodParse(triggerSecret, secret);
		// A trigger that takes no webhooks has no secret to give a new one to.
		const current = triggerRow(this.#db, trigger);
		if (current?.pullRequest || current?.schedule != null) {
			return refused("This trigger has no secret: it takes no webhooks");
		}
		if (current?.mailIngress && secret === undefined) {
			return refused("Use the signing secret created by Mail");
		}
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return refused(sealer.unavailable);
		const sealed = await sealer.seal(triggerPlace(trigger), next);
		// The trigger can have been given a schedule while the secret was sealed. Only a row that
		// still takes webhooks may gain the new credential.
		return this.#write(() => {
			const latest = triggerRow(this.#db, trigger);
			if (!latest) return null;
			if (latest.pullRequest || latest.schedule != null) {
				return refused("This trigger has no secret: it takes no webhooks");
			}
			if (latest.mailIngress && secret === undefined) {
				return refused("Use the signing secret created by Mail");
			}
			const replaced = replaceSecret(
				this.#db,
				trigger,
				sealed,
				secretStartOf(next),
				Date.now(),
				latest.mailIngress !== null,
			);
			return replaced && { trigger: replaced, secret: next };
		});
	}
}
