/**
 * The registry's turns: beginning the run of a person's message, a team's edge, a trigger's
 * delivery, a review, an outside task or a failed check, and preparing what each needs. What other
 * areas also use stays on `RegistryDO`, which is handed in.
 */
import {
	type AgentSnapshot,
	conversationBranch,
	type EvaluationSetupManifest,
	FILES_NOT_OFFERED,
	type FilesSettings,
	filesOffered,
	registryRowId as id,
	isKeyedProvider,
	type ProviderRefusal,
	RELEASE_SCRIPT_MODEL,
	REVIEW_MESSAGE_LIMIT,
	type ReleasePilotScope,
	SANDBOX_BUDGET_SPENT,
	SANDBOX_NOT_INVITED,
	SANDBOX_NOT_OFFERED,
	type SandboxRepository,
	type SandboxSettings,
	sandboxLimits,
	sandboxOfferTo,
	type TurnVia,
	turnVia,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { eq } from "drizzle-orm";
import type { RegistryBudget } from "./budget";
import {
	type CheckReceipt,
	type CheckReceiptReason,
	checkReceipt,
	checkTurnsOf,
	settleCheckReceipt,
	startCheckReceipt,
} from "./check-continuations";
import {
	type ConversationTurn,
	conversationParties,
	noteTurn,
	startNestedConversation,
} from "./conversations";
import * as schema from "./db/schema";
import { agentRepository, agentSnapshot } from "./definitions";
import {
	evaluationCandidate,
	getEvaluationSetup,
	type RunEvaluationSetup,
	sealEvaluationSetup,
} from "./evaluation-setup";
import { textAtMost } from "./inline-checks";
import { mailDraftScope } from "./mail-ingress";
import { agentServers, turnServers } from "./mcp-servers";
import { flowPromptOf, outsideTaskOf, settleOutsideTask } from "./outside-tasks";
import {
	failReview,
	retryReview,
	reviewOfConversation,
	reviewRepository,
	startReview,
} from "./pull-request-reviews";
import { agentPause, PAUSED_AGENT } from "./queries";
import type { RegistryCheckContinuations } from "./registry-check-continuations";
import type { RegistryEnvironment } from "./registry-environment";
import type { RegistryProviderKeys } from "./registry-provider-keys";
import {
	queueReleaseLink,
	type releaseLinkSettings,
	type scriptedReleaseMode,
} from "./release-links";
import { beginRun, hasRuns, latestRunStatus, refuseRun } from "./runs";
import { GITHUB_NOT_SET_UP, githubSetUp, type SourceEnv } from "./sources";
import type { Db } from "./state";
import { nestedTurnPlan, teamTurnPlan } from "./team-turns";
import { type TeamPosition, turnEdges } from "./teams";
import { listToolRules } from "./tool-rules";
import type { PendingTrackReport } from "./track-report-outbox";
import type { TrackReport } from "./track-reports";
import {
	currentMailReservation,
	deliveryOf,
	matchesScriptedExecution,
	onTurn,
	releaseEnrollment,
	releaseExecutionContext,
	releaseReservation,
	releaseTarget,
	settleDelivery,
	settleMailReservation,
	trackQueuedReport,
	trackRefusalReport,
	triggerRow,
} from "./triggers";
import { refused, type TurnRefusal } from "./turn-refusals";

type PreparedTurn = Omit<ConversationTurn, "runId"> & {
	/** The run id chosen before the meter admission, so the run and its hold share one stable key. */
	preparedRunId: string;
	/** The month and key of the deployment budget hold, when one was admitted. */
	admission?: { key: string; month: string };
};

function publicTurn(
	prepared: PreparedTurn,
	runId: string,
	extra: Partial<ConversationTurn> = {},
): ConversationTurn {
	const { preparedRunId: _preparedRunId, admission: _admission, ...turn } = prepared;
	return { ...turn, runId, ...extra };
}

export function admissionKey(runId: string): string {
	return `sandbox-admission:${runId}`;
}

/** How long a fresh read's clearance holds for the turn it asked for. */
const CHECK_CLEARED_MS = 2 * 60 * 1000;

type Parties = NonNullable<ReturnType<typeof conversationParties>>;
type Delivery = NonNullable<ReturnType<typeof deliveryOf>>;
type Release = ReturnType<typeof releaseReservation>;

/** What a trigger's turn queued for Track, published once its write is done. */
type TriggerReports = { queued?: PendingTrackReport; outcome?: PendingTrackReport };

interface Host {
	db: Db;
	ctx: DurableObjectState;
	env: () => unknown;
	write: <T>(fn: () => T) => T;
	budget: RegistryBudget;
	providerKeys: RegistryProviderKeys;
	environment: RegistryEnvironment;
	checkContinuations: RegistryCheckContinuations;
	scheduleAlarm: () => Promise<void>;
	workspaceIsDeleted: () => boolean;
	standInTurns: () => boolean;
	beforeTriggerStart: () => Promise<void>;
	currentReleaseScope: () => ReleasePilotScope | null;
	scriptedReleaseMode: (
		triggerId: string,
		scope?: ReleasePilotScope | null,
	) => ReturnType<typeof scriptedReleaseMode>;
	scopeOwnsRelease: (
		scope: ReleasePilotScope | null,
		release: typeof schema.releaseReceipts.$inferSelect,
	) => boolean;
	releaseLinkSettings: () => ReturnType<typeof releaseLinkSettings>;
	queueTrackReport: (report: TrackReport, now: number) => PendingTrackReport | undefined;
	publishTrackReports: (...reports: (PendingTrackReport | undefined)[]) => void;
	sweepExpiredRuns: () => void;
	reconcileSandboxAdmissions: () => Promise<unknown>;
	admitSandbox: (
		budgetSeconds: number,
		key: string,
		seconds: number,
	) => Promise<{ admitted: boolean; month: string } | null>;
	releaseSandboxAdmission: (key: string, month: string) => Promise<void>;
}

export class RegistryTurns {
	readonly #db: Host["db"];
	readonly #write: Host["write"];
	readonly #budget: Host["budget"];
	readonly #providerKeys: Host["providerKeys"];
	readonly #environment: Host["environment"];
	readonly #checkContinuations: Host["checkContinuations"];
	readonly #scheduleAlarm: Host["scheduleAlarm"];
	readonly #scriptedReleaseMode: Host["scriptedReleaseMode"];
	readonly #scopeOwnsRelease: Host["scopeOwnsRelease"];
	readonly #releaseLinkSettings: Host["releaseLinkSettings"];
	readonly #queueTrackReport: Host["queueTrackReport"];
	readonly #publishTrackReports: Host["publishTrackReports"];
	readonly #sweepExpiredRuns: Host["sweepExpiredRuns"];
	readonly #reconcileSandboxAdmissions: Host["reconcileSandboxAdmissions"];
	readonly #admitSandbox: Host["admitSandbox"];
	readonly #releaseSandboxAdmission: Host["releaseSandboxAdmission"];
	private readonly ctx: DurableObjectState;
	readonly #env: () => unknown;
	private readonly workspaceIsDeleted: Host["workspaceIsDeleted"];
	private readonly standInTurns: Host["standInTurns"];
	private readonly beforeTriggerStart: Host["beforeTriggerStart"];
	private readonly currentReleaseScope: Host["currentReleaseScope"];

	constructor(host: Host) {
		this.#db = host.db;
		this.#write = host.write;
		this.#budget = host.budget;
		this.#providerKeys = host.providerKeys;
		this.#environment = host.environment;
		this.#checkContinuations = host.checkContinuations;
		this.#scheduleAlarm = host.scheduleAlarm;
		this.#scriptedReleaseMode = host.scriptedReleaseMode;
		this.#scopeOwnsRelease = host.scopeOwnsRelease;
		this.#releaseLinkSettings = host.releaseLinkSettings;
		this.#queueTrackReport = host.queueTrackReport;
		this.#publishTrackReports = host.publishTrackReports;
		this.#sweepExpiredRuns = host.sweepExpiredRuns;
		this.#reconcileSandboxAdmissions = host.reconcileSandboxAdmissions;
		this.#admitSandbox = host.admitSandbox;
		this.#releaseSandboxAdmission = host.releaseSandboxAdmission;
		this.ctx = host.ctx;
		this.#env = host.env;
		this.workspaceIsDeleted = host.workspaceIsDeleted;
		this.standInTurns = host.standInTurns;
		this.beforeTriggerStart = host.beforeTriggerStart;
		this.currentReleaseScope = host.currentReleaseScope;
	}

	private get env() {
		return this.#env();
	}

	/**
	 * Begins a turn of a conversation, for the runtime alone: it notes the turn, opens a run for it,
	 * and hands over the agent as it is now with the workspace's key for its provider, opened. The
	 * runtime keeps the key in memory for the turn and sends it nowhere but the provider, and
	 * reports how the run ended with `finishRun`.
	 *
	 * In a conversation with a team, the team's lead answers. With `via`, the turn is a nested one
	 * that another turn of a team asked for by taking an edge, in a new conversation with this id
	 * (`./team-turns.ts`).
	 */
	async beginTurn(
		conversationId: string,
		text: string,
		via?: TurnVia,
	): Promise<ConversationTurn | ProviderRefusal> {
		const conversation = zodParse(id, conversationId);
		const message = zodParse(textAtMost(REVIEW_MESSAGE_LIMIT), text);
		if (via !== undefined)
			return this.#beginNestedTurn(conversation, message, zodParse(turnVia, via));
		const parties = conversationParties(this.#db, conversation);
		if (!parties) return refused("This conversation was deleted");
		if (parties.rootId !== null) {
			return refused("This conversation was a turn of a team's agent, so it cannot go on");
		}
		if (parties.triggerId !== null) {
			return refused("This conversation was started by a trigger, so it cannot go on");
		}
		this.#write(() => noteTurn(this.#db, conversation, message, Date.now()));
		const plan = this.#planTurn(parties, true);
		if ("status" in plan) return plan;
		const { agent, position } = plan;
		const decline = (refusal: TurnRefusal) =>
			this.#declinePersonTurn(parties, conversation, agent, position, refusal);
		if (agentPause(this.#db, agent.agentId)) {
			return this.#write(() => decline(refused(PAUSED_AGENT)));
		}
		const setup = this.#setupCapture(parties, conversation, agent, position);
		const prepared = await this.#prepareTurn(conversation, agent, position, true, {
			observeSetup: setup.observe,
		});
		if ("status" in prepared) return this.#write(() => decline(prepared));
		// The limits decide again as the run begins: other turns may have begun while this one
		// awaited.
		const turn = this.#write(() =>
			this.#startPersonTurn(parties, conversation, agent, position, prepared, setup.evaluate),
		);
		if (!("status" in turn)) await this.#scheduleAlarm();
		return turn;
	}

	/**
	 * A pause or limit refusal is a turn's outcome too: records it where the person looks for
	 * what became of their message. Other refusals still say why only in the conversation.
	 */
	#declinePersonTurn(
		parties: Parties,
		conversation: string,
		agent: AgentSnapshot,
		position: TeamPosition | null,
		refusal: TurnRefusal,
	): ProviderRefusal {
		const record =
			refusal.message === PAUSED_AGENT ||
			refusal.trackReason === "waiting-for-slot" ||
			refusal.trackReason === "budget-limit";
		if (!record) return refused(refusal.message);
		const now = Date.now();
		const replayOf =
			parties.replayOf !== null && !hasRuns(this.#db, conversation) ? parties.replayOf : null;
		refuseRun(
			this.#db,
			{
				agent,
				conversationId: conversation,
				startedBy: parties.startedBy,
				teamPath: position?.path ?? null,
				replayOf,
			},
			refusal.message,
			now,
		);
		return refused(refusal.message);
	}

	/**
	 * Whether this turn can be kept as a case's setup: `observe` looks while the turn is prepared,
	 * `evaluate` seals what it saw as the run begins.
	 */
	#setupCapture(
		parties: Parties,
		conversation: string,
		agent: AgentSnapshot,
		position: TeamPosition | null,
	) {
		const candidate = (verifiedPin?: EvaluationSetupManifest["instructions"]) => {
			try {
				// Later turns need only the ordinary snapshot. The write below checks again for races.
				if (!verifiedPin && hasRuns(this.#db, conversation, true)) return "not-first-turn";
				if (
					parties.teamId !== null ||
					position !== null ||
					parties.replayOf !== null ||
					reviewOfConversation(this.#db, conversation) ||
					outsideTaskOf(this.#db, conversation)
				)
					return "unsupported-turn";
				if (this.standInTurns()) return "stand-in";
				if ((this.env as { TARGET_RULE?: string }).TARGET_RULE === "enforce")
					return "policy-mismatch";
				return evaluationCandidate(this.#db, agent, verifiedPin);
			} catch {
				return "capture-unavailable";
			}
		};
		const plannedSetup = candidate();
		let matchesPrepared = false;
		const observeSetup =
			typeof plannedSetup === "string"
				? undefined
				: () => {
						const current = candidate(plannedSetup.manifest.instructions);
						matchesPrepared = typeof current !== "string" && current.stamp === plannedSetup.stamp;
					};
		const evaluate = (prepared: PreparedTurn): RunEvaluationSetup => {
			try {
				if (hasRuns(this.#db, conversation, true)) return { reason: "not-first-turn" };
				if (typeof plannedSetup === "string") return { reason: plannedSetup };
				const current = candidate(plannedSetup.manifest.instructions);
				if (typeof current === "string") return { reason: current };
				if (
					!matchesPrepared ||
					current.stamp !== plannedSetup.stamp ||
					!conversationParties(this.#db, conversation) ||
					!prepared.sandbox ||
					prepared.files ||
					prepared.memory ||
					prepared.mcpServers.length ||
					prepared.edges.length ||
					JSON.stringify(prepared.repository) !== JSON.stringify(plannedSetup.repository)
				)
					return { reason: "definition-changed" };
				return sealEvaluationSetup(plannedSetup);
			} catch {
				return { reason: "capture-unavailable" };
			}
		};
		return { observe: observeSetup, evaluate };
	}

	/** The write that begins a person's run: the pause and the limits decide again here. */
	#startPersonTurn(
		parties: Parties,
		conversation: string,
		agent: AgentSnapshot,
		position: TeamPosition | null,
		prepared: PreparedTurn,
		evaluate: (prepared: PreparedTurn) => RunEvaluationSetup,
	): ConversationTurn | ProviderRefusal {
		const decline = (refusal: TurnRefusal) =>
			this.#declinePersonTurn(parties, conversation, agent, position, refusal);
		const caseRefusal = (reason: string) => refused(`This case cannot be run: ${reason}`);
		if (agentPause(this.#db, agent.agentId)) return decline(refused(PAUSED_AGENT));
		const cap = this.#budget.providerAdmissionRefusal(agent);
		if (cap) return decline(cap);
		const over = prepared.sandbox ? this.#budget.sandboxLimitRefusal(conversation, agent) : null;
		if (over) return decline(over);
		const replayOf =
			parties.replayOf !== null && !hasRuns(this.#db, conversation) ? parties.replayOf : null;
		const setup = evaluate(prepared);
		// A case run is one only if its setup is captured: that is what says it may run, with no
		// way out of the sandbox, and what it ran with.
		let pinned: { commit: string } | undefined;
		if (parties.caseOf !== null) {
			if (hasRuns(this.#db, conversation, true)) {
				return caseRefusal("it takes one message. Start another to run it again.");
			}
			const source = getEvaluationSetup(this.#db, parties.caseOf);
			if (source?.status !== "pinnable") {
				return caseRefusal("its commit and setup are no longer both pinned.");
			}
			if ("reason" in setup) return caseRefusal(`the agent's setup gives ${setup.reason}.`);
			if (setup.repositoryId !== source.startingRevision.repositoryId) {
				return caseRefusal("the agent now works on another repository.");
			}
			pinned = { commit: source.startingRevision.commit };
		}
		const runId = beginRun(
			this.#db,
			{
				agent,
				conversationId: conversation,
				startedBy: parties.startedBy,
				teamPath: position?.path ?? null,
				sandbox: prepared.sandbox,
				replayOf,
				runId: prepared.preparedRunId,
				reservation: prepared.reservation,
				evaluationSetup: setup,
				caseOf: parties.caseOf,
			},
			Date.now(),
		);
		this.ctx.storage.kv.delete(admissionKey(runId));
		return publicTurn(prepared, runId, {
			origin: parties.replayOf === null ? "person" : "replay",
			...(pinned && { caseRun: pinned }),
		});
	}

	/**
	 * Begins the run of a trigger's delivery, for the runtime alone, in the conversation
	 * `receiveTrigger` opened or, for a per-issue trigger, kept for it. Only deliveries take turns
	 * in such a conversation, one at a time, and their messages are the trigger's, not a person's.
	 */
	async beginTriggerTurn(
		conversationId: string,
		text: string,
		attemptId?: string,
	): Promise<ConversationTurn | ProviderRefusal> {
		const conversation = zodParse(id, conversationId);
		const message = zodParse(textAtMost(REVIEW_MESSAGE_LIMIT), text);
		// A callback from before the upgrade may only start a row from before the upgrade.
		const attempt = attemptId === undefined ? null : zodParse(id, attemptId);
		const parties = conversationParties(this.#db, conversation);
		if (!parties || parties.triggerId === null) {
			return refused("This conversation was not opened by a trigger");
		}
		const delivery = deliveryOf(this.#db, conversation, attempt);
		const gone = refused("This delivery has had its run already");
		if (!delivery) return gone;
		const mailPin = triggerRow(this.#db, delivery.triggerId)?.mailIngress;
		const mail = mailPin != null;
		const mailDrafts = mailPin && mailDraftScope(delivery.id, mailPin);
		if (mail && !mailDrafts) return gone;
		const release = releaseReservation(this.#db, delivery.triggerId, delivery.id);
		const scripted = release?.execution?.scripted === true;
		const current = () => {
			const active = deliveryOf(this.#db, conversation, delivery.attemptId);
			return (
				active?.id === delivery.id &&
				active.receivedAt === delivery.receivedAt &&
				active.attemptId === delivery.attemptId &&
				(!mail || currentMailReservation(this.#db, delivery, Date.now()))
			);
		};
		if (mail && !current()) return gone;
		const reservation = delivery.trackReport;
		const reports: TriggerReports = {};
		const decline = (refusal: TurnRefusal) => {
			settleDelivery(this.#db, delivery, { error: refusal.message });
			if (reservation && !reservation.refused) {
				const now = Date.now();
				reports.outcome = this.#queueTrackReport(
					trackRefusalReport(
						reservation,
						refusal.trackReason ?? "unavailable",
						now,
						refusal.trackDetail,
					),
					now,
				);
			}
			return refused(refusal.message);
		};
		const settle = (refusal: TurnRefusal) => {
			const result = this.#write(() => (current() ? decline(refusal) : gone));
			this.#publishTrackReports(reports.outcome);
			return result;
		};
		if (mail && !triggerRow(this.#db, delivery.triggerId)?.active) {
			return settle(refused("The Mail receiver is paused"));
		}
		const pilotRefusal = () =>
			this.#releaseRefusal(parties, conversation, message, delivery, release);
		const before = pilotRefusal();
		if (before) return settle(before);
		const plan = this.#planTurn(parties);
		if ("status" in plan) return settle(plan);
		const changed = pilotRefusal();
		if (changed) return settle(changed);
		const mailSetupError = "Mail drafts need a dedicated agent and its scoped Mail connection";
		if (
			mail &&
			(plan.agent.engine !== "gateweave" ||
				plan.agent.sandbox ||
				plan.agent.files ||
				plan.agent.memory)
		) {
			return settle(refused(mailSetupError));
		}
		// A retry that may run needs its new key before admission: the meter hold, marker, run and
		// settlement all use it. The terminal report of the refusal is still left alone unless the
		// run begins.
		const retryKey = reservation?.refused ? crypto.randomUUID() : undefined;
		const prepared: PreparedTurn | TurnRefusal = scripted
			? {
					// An older Runtime rejects a keyed provider with no key before model dispatch.
					agent: { ...plan.agent, provider: "anthropic", model: RELEASE_SCRIPT_MODEL },
					key: null,
					mcpServers: [],
					toolRules: [],
					edges: [],
					sandbox: false,
					repository: null,
					memory: false,
					scriptedRelease: true,
					preparedRunId: crypto.randomUUID(),
				}
			: await this.#prepareTurn(conversation, plan.agent, plan.position, true, {
					preferredRunId: retryKey ?? reservation?.key,
					expectedReleaseContext: release?.execution?.definition,
				});
		if ("status" in prepared) return settle(prepared);
		if (release) await this.beforeTriggerStart();
		const { startedBy, triggerId } = parties;
		const result = this.#write(() =>
			this.#startTriggerRun({
				startedBy,
				triggerId,
				conversation,
				message,
				delivery,
				release,
				scripted,
				plan,
				prepared,
				retryKey,
				reserved: reservation,
				reports,
				current,
				pilotRefusal,
				decline,
				gone,
				mail,
				mailDrafts,
			}),
		);
		this.#publishTrackReports(reports.queued, reports.outcome);
		// A retried delivery's replacement key belongs to this attempt alone, so a refusal in the
		// write can release its hold at once; a person's retry instead reuses its key idempotently.
		if ("status" in result && (retryKey !== undefined || release !== null) && prepared.admission) {
			this.ctx.waitUntil(
				this.#releaseSandboxAdmission(prepared.admission.key, prepared.admission.month).catch(
					(error: unknown) => {
						console.error("registry: the sandbox admission could not be released", error);
					},
				),
			);
		}
		// Keep the first alarm for an accepted release in the same storage turn as its link write.
		if (!("status" in result)) await this.#scheduleAlarm();
		return result;
	}

	/** Why the release pilot's configuration keeps this delivery from running, or null. */
	#releaseRefusal(
		parties: Parties,
		conversation: string,
		message: string,
		delivery: Delivery,
		release: Release,
	): TurnRefusal | null {
		const scripted = release?.execution?.scripted === true;
		const scope = this.currentReleaseScope();
		const mode = this.#scriptedReleaseMode(delivery.triggerId, scope);
		if (scripted) {
			const trigger = triggerRow(this.#db, delivery.triggerId);
			if (mode !== "scripted" || !this.#scopeOwnsRelease(scope, release))
				return refused("The scripted release configuration changed");
			if (!trigger?.active) return refused("The release trigger is paused");
			const live = conversationParties(this.#db, conversation);
			if (
				live?.triggerId !== delivery.triggerId ||
				live.teamId !== null ||
				live.agentId !== release.execution?.agentId ||
				message !== release.text ||
				!matchesScriptedExecution(this.#db, trigger, release)
			)
				return refused("The accepted release execution changed");
			return null;
		}
		if (
			mode !== "ordinary" ||
			releaseEnrollment(this.#db, delivery.triggerId)?.execution?.scripted
		) {
			return refused("This trigger requires a signed scripted release");
		}
		if (!release) return null;
		const trigger = triggerRow(this.#db, delivery.triggerId);
		if (!this.#scopeOwnsRelease(scope, release)) {
			return refused("The release pilot configuration changed");
		}
		if (!trigger?.active) return refused("The release trigger is paused");
		if (trigger.schedule !== null || trigger.pullRequest) {
			return refused("The accepted release route changed");
		}
		const route =
			trigger.teamId === parties.teamId &&
			(trigger.teamId !== null || trigger.agentId === parties.agentId);
		const live = route
			? this.#planTurn({
					agentId: trigger.agentId ?? parties.agentId,
					teamId: trigger.teamId,
				})
			: null;
		if (
			!release.execution ||
			trigger.prompt !== release.execution.prompt ||
			releaseTarget(trigger) !== release.execution.target ||
			message !== release.text ||
			!route ||
			!live ||
			"status" in live ||
			live.agent.agentId !== release.execution.agentId ||
			releaseExecutionContext(this.#db, live.agent.agentId, live.position) !==
				release.execution.definition
		) {
			return refused("The accepted release execution changed");
		}
		return null;
	}

	/** The write that begins a delivery's run. Everything that may have changed is asked again. */
	#startTriggerRun({
		startedBy,
		triggerId,
		conversation,
		message,
		delivery,
		release,
		scripted,
		plan,
		prepared,
		retryKey,
		reserved,
		reports,
		current,
		pilotRefusal,
		decline,
		gone,
		mail,
		mailDrafts,
	}: {
		startedBy: Parties["startedBy"];
		triggerId: string;
		conversation: string;
		message: string;
		delivery: Delivery;
		release: Release;
		scripted: boolean;
		plan: { agent: AgentSnapshot; position: TeamPosition | null };
		prepared: PreparedTurn;
		retryKey: string | undefined;
		reserved: Delivery["trackReport"];
		reports: TriggerReports;
		current: () => boolean;
		pilotRefusal: () => TurnRefusal | null;
		decline: (refusal: TurnRefusal) => TurnRefusal;
		gone: TurnRefusal;
		mail: boolean;
		mailDrafts: ReturnType<typeof mailDraftScope> | null | undefined;
	}): ConversationTurn | ProviderRefusal {
		let reservation = reserved;
		// A retry or another delivery about this issue may have taken the turn while we awaited.
		if (!current()) return gone;
		if (mail && !triggerRow(this.#db, delivery.triggerId)?.active) {
			return decline(refused("The Mail receiver is paused"));
		}
		const changed = pilotRefusal();
		if (changed) return decline(changed);
		if (this.workspaceIsDeleted()) return decline(refused("This workspace was deleted"));
		if (agentPause(this.#db, plan.agent.agentId)) return decline(refused(PAUSED_AGENT));
		const cap = scripted ? null : this.#budget.providerAdmissionRefusal(plan.agent);
		if (cap) return decline(cap);
		const over = prepared.sandbox
			? this.#budget.sandboxLimitRefusal(conversation, plan.agent)
			: null;
		if (over) return decline(over);
		const now = Date.now();
		// Further refusals of this delivery keep the first terminal report. A retry
		// that can run reserves a new ID, so it never reopens that terminal report.
		if (reservation?.refused) {
			reservation = {
				...reservation,
				key: retryKey ?? crypto.randomUUID(),
				queuedAt: now,
				refused: false,
			};
			reports.queued = this.#queueTrackReport(trackQueuedReport(reservation), now);
		}
		const trackReport = reservation && {
			target: reservation.target,
			runningAt: Math.max(now, reservation.queuedAt + 1),
		};
		noteTurn(this.#db, conversation, message, now);
		const runId = beginRun(
			this.#db,
			{
				agent: plan.agent,
				conversationId: conversation,
				startedBy,
				teamPath: plan.position?.path ?? null,
				sandbox: prepared.sandbox,
				runId: reservation?.key ?? prepared.preparedRunId,
				trackReport,
				reservation: prepared.reservation,
				scriptedRelease: scripted,
			},
			now,
		);
		this.ctx.storage.kv.delete(admissionKey(runId));
		settleDelivery(this.#db, { ...delivery, trackReport: reservation }, { runId });
		if (mail) settleMailReservation(this.#db, delivery, runId);
		if (release) {
			const settings = this.#releaseLinkSettings();
			const workspace = this.ctx.id.name;
			if (settings && workspace)
				queueReleaseLink(this.#db, settings, workspace, release, runId, now);
		}
		if (trackReport) {
			reports.outcome = this.#queueTrackReport(
				{
					target: trackReport.target,
					key: runId,
					sentAt: trackReport.runningAt,
					phase: { state: "running", startedAt: now },
				},
				now,
			);
		}
		return publicTurn(prepared, runId, {
			origin: "trigger",
			...(mailDrafts && { mailDrafts }),
			triggerPrompt: release?.execution?.prompt ?? triggerRow(this.#db, triggerId)?.prompt,
		});
	}

	/**
	 * Begins the run of a review's delivery, for the runtime alone, in the conversation the alarm
	 * opened for it. The run has the agent's sandbox on the pull request's repository, and the
	 * message is the review's. A refusal because every sandbox is in use or the day's minutes are
	 * used up sends the review back to the queue; another ends it as failed.
	 */
	async beginReviewTurn(
		conversationId: string,
		text: string,
		attemptId?: string,
	): Promise<ConversationTurn | ProviderRefusal> {
		const conversation = zodParse(id, conversationId);
		const message = zodParse(textAtMost(REVIEW_MESSAGE_LIMIT), text);
		const attempt = attemptId === undefined ? null : zodParse(id, attemptId);
		const parties = conversationParties(this.#db, conversation);
		if (!parties || parties.triggerId === null) {
			return refused("This conversation was not opened by a trigger");
		}
		const delivery = deliveryOf(this.#db, conversation, attempt);
		const review = reviewOfConversation(this.#db, conversation);
		const gone = refused("This review has had its run already");
		if (!delivery || review?.status !== "queued") return gone;
		const current = () => {
			const now = reviewOfConversation(this.#db, conversation);
			const active = deliveryOf(this.#db, conversation, delivery.attemptId);
			return (
				now?.status === "queued" &&
				now.id === review.id &&
				active?.id === delivery.id &&
				active.attemptId === delivery.attemptId
			);
		};
		const decline = (refusal: TurnRefusal) => {
			const now = Date.now();
			settleDelivery(this.#db, delivery, { error: refusal.message });
			if (refusal.trackReason === "waiting-for-slot" || refusal.trackReason === "budget-limit") {
				retryReview(this.#db, review, now, refusal.message);
			} else {
				failReview(this.#db, review, refusal.message, now);
			}
			return refusal;
		};
		const settle = (refusal: TurnRefusal) =>
			this.#write(() => (current() ? decline(refusal) : gone));
		const plan = this.#planTurn(parties);
		if ("status" in plan) return settle(plan);
		const { agent } = plan;
		if (!agent.sandbox || agent.engine !== "gateweave") {
			return settle(
				refused(
					`${agent.name} cannot review: a review agent runs on Gateweave's own loop, with a sandbox`,
				),
			);
		}
		const boundElsewhere = (): boolean => {
			const bound = this.#db
				.select({ repositoryId: schema.agentDefinitions.repositoryId })
				.from(schema.agentDefinitions)
				.where(eq(schema.agentDefinitions.agentId, agent.agentId))
				.get()?.repositoryId;
			return Boolean(bound) && bound !== review.repositoryId;
		};
		if (boundElsewhere()) {
			return settle(
				refused(`${agent.name} is for another repository, so it cannot review this pull request`),
			);
		}
		const repository = reviewRepository(this.#db, review);
		if ("problem" in repository) return settle(refused(repository.problem, "needs-mapping"));
		const prepared = await this.#prepareTurn(conversation, agent, null, true, {
			review: repository,
		});
		if ("status" in prepared) return settle(prepared);
		let report: PendingTrackReport | undefined;
		const turn = this.#write((): ConversationTurn | ProviderRefusal => {
			// A retry may have taken the review over while the key was opened.
			if (!current()) return gone;
			if (boundElsewhere()) {
				return decline(
					refused(`${agent.name} is for another repository, so it cannot review this pull request`),
				);
			}
			if (this.workspaceIsDeleted()) return decline(refused("This workspace was deleted"));
			if (agentPause(this.#db, agent.agentId)) return decline(refused(PAUSED_AGENT));
			const cap = this.#budget.providerAdmissionRefusal(agent);
			if (cap) return decline(cap);
			// The sandbox slots and the day's minutes decide as the run begins: other turns may have
			// begun while this one awaited. A run is what holds a slot, so none is held before it.
			const over = this.#budget.sandboxLimitRefusal(conversation, agent);
			if (over) return decline(over);
			const now = Date.now();
			const sourceTrackReport = this.#db
				.select({ trackReport: schema.runs.trackReport })
				.from(schema.runs)
				.where(eq(schema.runs.id, review.sourceRunId))
				.get()?.trackReport;
			const trackReport = sourceTrackReport && {
				target: sourceTrackReport.target,
				runningAt: now,
			};
			noteTurn(this.#db, conversation, message, now);
			const runId = beginRun(
				this.#db,
				{
					agent,
					conversationId: conversation,
					startedBy: parties.startedBy,
					sandbox: prepared.sandbox,
					runId: prepared.preparedRunId,
					trackReport,
					reservation: prepared.reservation,
				},
				now,
			);
			this.ctx.storage.kv.delete(admissionKey(runId));
			settleDelivery(this.#db, delivery, { runId });
			startReview(this.#db, review, runId, now);
			if (trackReport) {
				report = this.#queueTrackReport(
					{
						target: trackReport.target,
						key: runId,
						sentAt: trackReport.runningAt,
						phase: { state: "running", startedAt: now },
					},
					now,
				);
			}
			return publicTurn(prepared, runId, {
				origin: "trigger",
				review: { number: review.number, head: review.head },
			});
		});
		this.#publishTrackReports(report);
		// A review that is running is given up on if its run never reports: the alarm is set for it.
		if (!("status" in turn)) await this.#scheduleAlarm();
		return turn;
	}

	/**
	 * Begins the run of an outside task's conversation, for the runtime alone, in the conversation
	 * `admitOutsideTask` opened for it. Only that task takes a turn there, once, and its message
	 * is the MCP client's, not the person's who asked.
	 */
	async beginOutsideTurn(
		conversationId: string,
		text: string,
	): Promise<ConversationTurn | ProviderRefusal> {
		const conversation = zodParse(id, conversationId);
		const message = zodParse(textAtMost(REVIEW_MESSAGE_LIMIT), text);
		const parties = conversationParties(this.#db, conversation);
		if (!parties || parties.triggerId !== null) {
			return refused("This conversation was not opened by an outside task");
		}
		if (!outsideTaskOf(this.#db, conversation)) {
			return refused("This task has had its run already");
		}
		const settle = (refusal: ProviderRefusal) => {
			this.#write(() => settleOutsideTask(this.#db, conversation, { error: refusal.message }));
			return refusal;
		};
		const plan = this.#planTurn(parties);
		if ("status" in plan) return settle(plan);
		const prepared = await this.#prepareTurn(conversation, plan.agent, plan.position, true);
		if ("status" in prepared) return settle(prepared);
		const { startedBy } = parties;
		const turn = this.#write(() => {
			// A retry may have taken the task over while the key was opened.
			const task = outsideTaskOf(this.#db, conversation);
			if (!task) return refused("This task has had its run already");
			if (agentPause(this.#db, plan.agent.agentId)) {
				settleOutsideTask(this.#db, conversation, { error: PAUSED_AGENT });
				return refused(PAUSED_AGENT);
			}
			const cap = this.#budget.providerAdmissionRefusal(plan.agent);
			if (cap) {
				settleOutsideTask(this.#db, conversation, { error: cap.message });
				return cap;
			}
			// And other turns may have taken the sandboxes, or the day's minutes.
			const over = prepared.sandbox
				? this.#budget.sandboxLimitRefusal(conversation, plan.agent)
				: null;
			if (over) {
				settleOutsideTask(this.#db, conversation, { error: over.message });
				return over;
			}
			const now = Date.now();
			noteTurn(this.#db, conversation, message, now);
			const runId = beginRun(
				this.#db,
				{
					agent: plan.agent,
					conversationId: conversation,
					startedBy,
					teamPath: plan.position?.path ?? null,
					sandbox: prepared.sandbox,
					runId: prepared.preparedRunId,
					reservation: prepared.reservation,
				},
				now,
			);
			this.ctx.storage.kv.delete(admissionKey(runId));
			settleOutsideTask(this.#db, conversation, { runId });
			// A flow's author wrote its step's prompt, so its own words are trusted as a trigger's are.
			const triggerPrompt = flowPromptOf(this.#db, task);
			return publicTurn(
				prepared,
				runId,
				triggerPrompt === null ? {} : { origin: "trigger", triggerPrompt },
			);
		});
		if (!("status" in turn)) await this.#scheduleAlarm();
		return turn;
	}

	/** Who answers a conversation's turn: its agent, or its team's lead, as they are now. */
	#planTurn(
		parties: {
			agentId: string;
			teamId: string | null;
		},
		allowPaused = false,
	): { agent: AgentSnapshot; position: TeamPosition | null } | ProviderRefusal {
		const plan =
			parties.teamId === null
				? { agent: agentSnapshot(this.#db, parties.agentId), position: null }
				: teamTurnPlan(this.#db, parties.teamId);
		if ("refused" in plan) return refused(plan.refused);
		if (!plan.agent) return refused("This agent was removed, so the conversation cannot go on");
		if (!allowPaused && agentPause(this.#db, plan.agent.agentId)) return refused(PAUSED_AGENT);
		return { agent: plan.agent, position: plan.position };
	}

	async #beginNestedTurn(
		conversation: string,
		text: string,
		via: TurnVia,
	): Promise<ConversationTurn | ProviderRefusal> {
		const plan = nestedTurnPlan(this.#db, via);
		if ("refused" in plan) return refused(plan.refused);
		// An ask is one model request without tools.
		const prepared = await this.#prepareTurn(
			conversation,
			plan.agent,
			plan.position,
			via.kind !== "ask",
		);
		if ("status" in prepared) return refused(prepared.message);
		// The graphs and the limits decide as the run begins, since they may have changed while the
		// key was opened, and other nested turns may have begun.
		const turn = this.#write((): ConversationTurn | ProviderRefusal => {
			const now = nestedTurnPlan(this.#db, via);
			if ("refused" in now) return refused(now.refused);
			if (now.agent.agentId !== plan.agent.agentId) {
				return refused("The team changed as this turn began");
			}
			const cap = this.#budget.providerAdmissionRefusal(plan.agent);
			if (cap) return refused(cap.message);
			const over = prepared.sandbox
				? this.#budget.sandboxLimitRefusal(conversation, plan.agent)
				: null;
			if (over) return refused(over.message);
			const at = Date.now();
			const started = startNestedConversation(
				this.#db,
				{
					id: conversation,
					agentId: now.agent.agentId,
					startedBy: now.startedBy,
					rootId: now.rootConversationId,
					text,
				},
				at,
			);
			if (!started) return refused("That conversation has had its turn already");
			const runId = beginRun(
				this.#db,
				{
					agent: plan.agent,
					conversationId: conversation,
					startedBy: now.startedBy,
					teamPath: now.position.path,
					parent: now.parent,
					sandbox: prepared.sandbox,
					runId: prepared.preparedRunId,
					reservation: prepared.reservation,
				},
				at,
			);
			this.ctx.storage.kv.delete(admissionKey(runId));
			return publicTurn(prepared, runId, { origin: "edge" });
		});
		if (!("status" in turn)) await this.#scheduleAlarm();
		return turn;
	}

	/**
	 * Where a turn works, decided before anything awaits: whether it has a sandbox or the
	 * repository's files, on which repository, or why it cannot.
	 */
	#turnWorkspace(
		conversation: string,
		agent: AgentSnapshot,
		tools: boolean,
		standIn: boolean,
		review: SandboxRepository | undefined,
	) {
		// The runtime's stand-in answers a stand-in turn, so it needs no provider's key or offer.
		const unanswered = standIn ? null : this.#budget.providerRefusal(agent);
		if (unanswered) return unanswered;
		// An ask has no tools, so it needs no sandbox either, but an engine such as Claude Code runs
		// only in one.
		const sandbox = agent.sandbox && (tools || agent.engine !== "gateweave");
		// Each registry is named for its workspace (`registryFor` in the app).
		const offer = sandbox
			? sandboxOfferTo(this.env as SandboxSettings, this.ctx.id.name ?? "")
			: null;
		if (offer === "none") {
			return refused(
				`${SANDBOX_NOT_OFFERED}, so ${agent.name} cannot answer. Whoever runs this server can turn them on; see the README.`,
				"sandbox-policy",
			);
		}
		if (offer === "by-invitation") {
			return refused(
				`${SANDBOX_NOT_INVITED}, so ${agent.name} cannot answer. Whoever runs this server can invite this workspace.`,
				"sandbox-policy",
			);
		}
		if (sandbox) {
			const over = this.#budget.sandboxLimitRefusal(conversation, agent);
			if (over) return over;
		}
		// Working on the repository's files without a sandbox asks for no sandbox, so no
		// offer, limit or meter of theirs decides here, and the run is not marked as having one. An
		// ask has no tools, so it has no files to work on either. The runtime gives such a turn no
		// file tools are behind the same switch (`FILES_ONLY_RUNS`): an agent is never told it can
		// edit files where the deployment has not said the path is ready.
		// A review reads the pull request's repository in the sandbox, with no files mode.
		const files = agent.files === true && tools && !review;
		if (files && !filesOffered(this.env as FilesSettings)) {
			return refused(`${FILES_NOT_OFFERED}, so ${agent.name} cannot answer.`, "files-policy");
		}
		const limits = sandboxLimits(this.env as SandboxSettings);
		// Read with the agent, before anything awaits, so a turn never mixes two versions of it.
		const repository =
			review ?? (sandbox || files ? agentRepository(this.#db, agent.agentId) : null);
		if (repository && "problem" in repository) {
			return refused(
				`${repository.problem}, so ${agent.name} cannot answer. An owner or admin can choose another repository on the agent, or reconnect it in Repositories.`,
				"needs-mapping",
			);
		}
		if (repository && !githubSetUp(this.env as SourceEnv)) {
			// A turn with files checks nothing out: it reads the repository through GitHub's API.
			const cannot = files ? "read" : "check out";
			return refused(
				`${GITHUB_NOT_SET_UP}, so ${agent.name} cannot ${cannot} ${repository.owner}/${repository.name}. Whoever runs this server can set it up; see the README.`,
				"needs-mapping",
			);
		}
		return { sandbox, files, limits, repository };
	}

	/**
	 * What a turn of `agent` in `conversation` needs besides its run: the key, opened, and with
	 * `tools`, its MCP servers, its sandbox and the edges it can take where it stands in a team.
	 */
	async #prepareTurn(
		conversation: string,
		agent: AgentSnapshot,
		position: TeamPosition | null,
		tools: boolean,
		{
			review,
			preferredRunId,
			expectedReleaseContext,
			observeSetup,
		}: {
			review?: SandboxRepository;
			preferredRunId?: string;
			expectedReleaseContext?: string;
			observeSetup?: () => void;
		} = {},
	): Promise<PreparedTurn | TurnRefusal> {
		await this.#reconcileSandboxAdmissions();
		this.#sweepExpiredRuns();
		if (
			expectedReleaseContext !== undefined &&
			releaseExecutionContext(this.#db, agent.agentId, position) !== expectedReleaseContext
		) {
			return refused("The accepted release execution changed");
		}
		const { provider } = agent;
		const standIn = this.standInTurns();
		const workspace = this.#turnWorkspace(conversation, agent, tools, standIn, review);
		if ("status" in workspace) return workspace;
		const { sandbox, files, limits, repository } = workspace;
		// A stand-in turn reaches nothing outside, so none of the agent's MCP servers either.
		// A review has the sandbox's tools and `submit_review` only: no servers, edges or memory.
		const servers = tools && !standIn && !review ? agentServers(this.#db, agent.agentId) : [];
		const edges = tools && position ? turnEdges(this.#db, position) : [];
		// Rules are read in the same synchronous segment as server selection: read after the
		// admissions below, a rule written or deleted in between would mix two snapshots into
		// one turn.
		const toolRules = servers.length > 0 ? listToolRules(this.#db) : [];
		// Observe the bindings in the same synchronous segment as tool and repository selection.
		observeSetup?.();
		const [opened, environment] = await Promise.all([
			// Workers AI has no key of the workspace's: the runtime uses the deployment's token, which
			// never passes through here.
			isKeyedProvider(provider) && !standIn ? this.#providerKeys.openKey(provider) : { key: null },
			servers.length > 0 ? this.#environment.openEnvironment(agent.agentId) : null,
		]);
		if ("status" in opened) return refused(opened.message, "provider");
		const mcpHosts = servers.flatMap(({ reading }) =>
			"server" in reading && reading.server.transport !== "stdio"
				? [new URL(reading.server.url).hostname]
				: [],
		);
		const mcpServers = this.#write(() => turnServers(this.#db, servers, environment, sandbox));
		if (
			expectedReleaseContext !== undefined &&
			releaseExecutionContext(this.#db, agent.agentId, position) !== expectedReleaseContext
		) {
			return refused("The accepted release execution changed");
		}
		const preparedRunId = preferredRunId ?? crypto.randomUUID();
		let admission: PreparedTurn["admission"];
		if (sandbox && limits.monthlyBudget !== null) {
			const admitted = await this.#admitSandbox(
				limits.monthlyBudget,
				preparedRunId,
				this.#budget.turnReservation().seconds ?? 0,
			);
			if (admitted === null) {
				return refused(
					`This server has a sandbox budget but no meter to keep it, so ${agent.name} cannot answer. Whoever runs this server can bind SANDBOX_METER; see the README.`,
					"sandbox-policy",
				);
			}
			if (!admitted.admitted) {
				return refused(
					`${SANDBOX_BUDGET_SPENT}, so ${agent.name} cannot answer until the month ends (UTC). Whoever runs this server can raise it.`,
					"budget-limit",
					"The server's sandbox budget for the month was reached. Retry when the month resets.",
				);
			}
			admission = { key: preparedRunId, month: admitted.month };
		}
		// The preparation may have waited on keys and servers. Sweep again just before the caller's
		// synchronous admission write, so a stale reservation cannot survive its timeout there.
		this.#sweepExpiredRuns();
		return {
			agent,
			key: opened.key,
			mcpServers,
			toolRules,
			...(mcpHosts.length > 0 && { mcpHosts }),
			edges,
			sandbox,
			repository,
			// Gateweave's own loop only, for now: an engine in the sandbox gets none.
			memory: tools && agent.memory && agent.engine === "gateweave" && !review,
			...(files ? { files: true as const } : {}),
			reservation: this.#budget.turnReservation(),
			preparedRunId,
			...(admission ? { admission } : {}),
		};
	}

	/**
	 * Begins the run of a failed check's turn, for the runtime alone, in the conversation that
	 * owns the pull request. Everything the fresh read found locally is asked again here, and
	 * the run, the receipt's mapping to it and the cap's count are one write.
	 */
	async beginCheckTurn(
		conversationId: string,
		receiptId: string,
		attemptId: string,
		text: string,
	): Promise<ConversationTurn | ProviderRefusal> {
		const conversation = zodParse(id, conversationId);
		const receipt = zodParse(id, receiptId);
		const attempt = zodParse(id, attemptId);
		const message = zodParse(textAtMost(REVIEW_MESSAGE_LIMIT), text);
		const gone = refused("This failed check has no turn to take");

		/** The receipt if this attempt still holds it, and whether a turn may begin now. */
		const admission = () => {
			const found = checkReceipt(this.#db, receipt);
			if (
				!this.#checkContinuations.turnsOn() ||
				found?.status !== "queued" ||
				found.attemptId !== attempt ||
				found.clearedAt === null ||
				Date.now() - found.clearedAt > CHECK_CLEARED_MS
			)
				return null;
			const end = (reason: CheckReceiptReason) => {
				settleCheckReceipt(this.#db, found.id, reason, Date.now());
				return null;
			};
			const local = this.#checkContinuations.local(found);
			if (typeof local === "string") return end(local);
			const { owned, optIn } = local;
			if (owned.conversationId !== conversation) return end("ownership");
			const parties = conversationParties(this.#db, conversation);
			if (
				!parties ||
				parties.rootId !== null ||
				parties.replayOf !== null ||
				parties.caseOf !== null ||
				owned.branch !== conversationBranch(conversation) ||
				(parties.triggerId !== null && !this.#triggerTakesCheckTurns(parties.triggerId))
			)
				return end("conversation");
			const plan = this.#planTurn(parties);
			if ("status" in plan) return end("turn_refused");
			const repository = agentRepository(this.#db, plan.agent.agentId);
			if (
				plan.agent.agentId !== owned.agentId ||
				!repository ||
				"problem" in repository ||
				repository.externalId !== found.externalId ||
				repository.installationId !== optIn.installationId
			)
				return end("conversation");
			// A run a person stopped waits for that person.
			if (latestRunStatus(this.#db, conversation) === "stopped") return end("waiting_for_owner");
			if (checkTurnsOf(this.#db, found.externalId, found.pullNumber) >= optIn.maxTurnsPerPr)
				return end("cap_reached");
			if (onTurn(this.#db, conversation, Date.now())) {
				this.#checkContinuations.defer(found);
				return null;
			}
			const { owner, name } = local.repository;
			const checkStart = {
				repository: `${owner}/${name}`,
				number: found.pullNumber,
				checks: found.checkNames ?? [],
			};
			return { found, parties, plan, checkStart };
		};
		const declined = (refusal: TurnRefusal, found: CheckReceipt) => {
			if (refusal.trackReason === "waiting-for-slot" || refusal.trackReason === "budget-limit") {
				this.#checkContinuations.defer(found);
			} else {
				settleCheckReceipt(this.#db, found.id, "turn_refused", Date.now());
			}
			return refused(refusal.message);
		};

		const before = this.#write(() => (this.workspaceIsDeleted() ? null : admission()));
		if (!before) return gone;
		const { plan } = before;
		const prepared = await this.#prepareTurn(conversation, plan.agent, plan.position, true);
		if ("status" in prepared) {
			return this.#write(() => {
				const now = admission();
				return now ? declined(prepared, now.found) : gone;
			});
		}
		const turn = this.#write((): ConversationTurn | ProviderRefusal => {
			if (this.workspaceIsDeleted()) return gone;
			// Another check, a person or an admin may have been first while the key was opened.
			const admitted = admission();
			if (!admitted || admitted.plan.agent.agentId !== plan.agent.agentId) return gone;
			const cap = this.#budget.providerAdmissionRefusal(plan.agent);
			if (cap) return declined(cap, admitted.found);
			const over = prepared.sandbox
				? this.#budget.sandboxLimitRefusal(conversation, plan.agent)
				: null;
			if (over) return declined(over, admitted.found);
			const now = Date.now();
			noteTurn(this.#db, conversation, message, now);
			const runId = beginRun(
				this.#db,
				{
					agent: plan.agent,
					conversationId: conversation,
					startedBy: admitted.parties.startedBy,
					teamPath: plan.position?.path ?? null,
					sandbox: prepared.sandbox,
					runId: prepared.preparedRunId,
					reservation: prepared.reservation,
					checkStart: admitted.checkStart,
				},
				now,
			);
			this.ctx.storage.kv.delete(admissionKey(runId));
			startCheckReceipt(this.#db, admitted.found, runId, now);
			// Not a person's turn: what it reads is text from outside, as a trigger's is.
			return publicTurn(prepared, runId, { origin: "trigger" });
		});
		if (!("status" in turn)) await this.#scheduleAlarm();
		return turn;
	}

	/** A trigger's conversation takes such a turn only while its trigger is an ordinary, live one. */
	#triggerTakesCheckTurns(triggerId: string): boolean {
		const trigger = triggerRow(this.#db, triggerId);
		return Boolean(
			trigger?.active &&
				!trigger.pullRequest &&
				!trigger.mailIngress &&
				!releaseEnrollment(this.#db, triggerId),
		);
	}
}
