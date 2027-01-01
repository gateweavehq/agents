/**
 * Triggers: inbound webhooks that start a run of an agent run by Gateweave, or of a team's lead,
 * in a conversation of the delivery's own, with no person in it, or, for a per-issue trigger, in
 * the conversation it keeps for the Gateweave Track issue the event is about. The app's gateway
 * hands each delivery to the registry, which checks its Standard Webhooks signature with the
 * trigger's secret, keeps one row per `webhook-id` so a retry starts nothing twice, and holds each
 * trigger to its runs per minute and per day. The runtime then begins the run
 * (`beginTriggerTurn`).
 *
 * A scheduled trigger takes no webhooks: the registry's alarm wakes when its next run is due
 * (`dueSchedules`), and the run is admitted the same way, under the same limits.
 */
import {
	assigneeNameOf,
	assigneeSkip,
	eventType,
	issueOfEvent,
	labelSkip,
	type MailIngressPin,
	nextScheduledRun,
	type ReleasePilotScope,
	SCHEDULE_EVENT,
	scheduleEvent,
	TRIGGER_LIMITS,
	TRIGGER_SECRET_PREFIX,
	type Trigger,
	type TriggerDelivery,
	type TriggerEntry,
	type TriggerHeaders,
	type TriggerSchedule,
	type TriggerTarget,
	triggerMessage,
	triggerStarter,
} from "@gateweave/agents-model";
import {
	check,
	link,
	matching,
	maxLength,
	minLength,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import {
	and,
	count,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	min,
	ne,
	notExists,
	or,
} from "drizzle-orm";
import * as v from "valibot";
import {
	agentDefinitions,
	agentMcpServers,
	agents,
	conversations,
	mailIngressReceipts,
	releaseReceipts,
	releaseTransportIds,
	runs,
	type TriggerDeliveryRow,
	teams,
	triggerDeliveries,
	triggers,
} from "./db/schema";
import { agentRepository, agentSnapshot } from "./definitions";
import { pinnedEnvironment, secretBinding } from "./environment";
import { MAIL_INGRESS_PROMPT, MAIL_INGRESS_WINDOW_MS, MAIL_RECEIVED } from "./mail-ingress";
import { connectedBindingFor } from "./mcp-oauth";
import { agentServers, serverVariables } from "./mcp-servers";
import { releaseReviews } from "./review-triggers";
import { RUN_TIMEOUT } from "./runs";
import type { Db } from "./state";
import { followEdge, type TeamPosition, teamLead, turnEdges } from "./teams";
import { undeliveredTrackReports } from "./track-report-outbox";
import {
	sameTrackIssue,
	type TrackRefusal,
	type TrackReport,
	type TrackReservation,
	trackRunTarget,
} from "./track-reports";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Deliveries are kept this long, which is how long a retry of one is known. */
export const DELIVERY_RETENTION = 7 * DAY;
/** Old deliveries one alarm deletes at most, so that a backlog does not hold the registry. */
export const DELIVERY_SWEEP_BATCH = 90;

/**
 * A delivery taken but whose run never began, as when the Worker stopped in between, is taken
 * again on a retry after this long.
 */
export const ACCEPT_TIMEOUT = MINUTE;

export const releaseFixtureTag = pipe(string(), matching(/^v0\.0\.0-[a-z0-9-]{1,80}$/));

const releaseEvent = strictObject({
	type: v.literal("release.published"),
	data: strictObject({
		repo: v.literal("gateweave-fixture/mmo-71"),
		tag: releaseFixtureTag,
		product: pipe(string(), minLength(1), maxLength(80)),
		url: pipe(string(), maxLength(300), link()),
		image: pipe(string(), maxLength(300), link(), v.startsWith("https://")),
		changelog: pipe(
			string(),
			minLength(1),
			check((value: string) => new TextEncoder().encode(value).length <= 2000, "Invalid input"),
		),
	}),
});

/** A release delivery as the trigger reads it, for the test that reads it as zod did. */
export const releaseEventForTest = releaseEvent;

/** Validate only the producer's bounded source fields before taking a release identity. */
export async function releaseEvidence(
	body: string,
): Promise<{ version: string; digest: string } | null> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return null;
	}
	const event = v.safeParse(releaseEvent, parsed);
	if (!event.success) return null;
	const { repo, tag, product, url, image, changelog } = event.output.data;
	if (url !== `https://github.com/${repo}/releases/tag/${tag}`) return null;
	const bytes = new TextEncoder().encode(
		JSON.stringify({ repo, tag, product, url, image, changelog }),
	);
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return {
		version: tag,
		digest: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
			"",
		),
	};
}

/** Non-secret identities of one direct release turn. Callable team edges are unsupported. */
export function releaseExecutionContext(
	db: Db,
	agentId: string,
	position: TeamPosition | null,
	scripted = false,
): string | null {
	const snapshot = agentSnapshot(db, agentId);
	const definition = db
		.select()
		.from(agentDefinitions)
		.where(eq(agentDefinitions.agentId, agentId))
		.get();
	if (!snapshot || !definition) return null;
	if (
		scripted &&
		(position ||
			snapshot.engine !== "gateweave" ||
			snapshot.sandbox ||
			snapshot.files ||
			snapshot.memory ||
			definition.envSetAssetId !== null ||
			db
				.select({ id: agentMcpServers.assetId })
				.from(agentMcpServers)
				.where(eq(agentMcpServers.agentId, agentId))
				.get())
	)
		return null;
	const { instructions: _instructions, updatedAt: _updatedAt, ...agent } = snapshot;
	if (agent.allowedTargets) agent.allowedTargets = agent.allowedTargets.toSorted();
	const repository = agent.sandbox || agent.files ? agentRepository(db, agentId) : null;
	const edges = position ? turnEdges(db, position) : [];
	// This pilot admits a direct turn only. A delegate resolves its own runtime context at dispatch.
	if (edges.length > 0) return null;
	const environment = scripted ? null : pinnedEnvironment(db, agentId);
	const environmentId = environment?.assetId;
	const secretNames = new Set(environment?.secrets.map(({ name }) => name) ?? []);
	const pinnedServers = scripted ? [] : agentServers(db, agentId);
	const servers = pinnedServers.map(({ assetId, version, name, tools, reading }) => ({
		assetId,
		version,
		name,
		tools: tools?.toSorted() ?? null,
		binding:
			"problem" in reading
				? { available: false }
				: {
						transport: reading.server.transport,
						variables: serverVariables(reading.server),
						secrets:
							environmentId && reading.server.transport !== "stdio"
								? serverVariables(reading.server)
										.filter((variable) => secretNames.has(variable))
										.map((variable) => ({
											name: variable,
											...secretBinding(db, environmentId, variable),
										}))
								: [],
						oauth:
							reading.server.transport === "stdio"
								? null
								: connectedBindingFor(db, assetId, reading.server.url),
					},
	}));
	return JSON.stringify({
		agent,
		definition: {
			instructionsAssetId: definition.instructionsAssetId,
			instructionsVersion: definition.instructionsVersion,
			envSetAssetId: definition.envSetAssetId,
			envSetVersion: definition.envSetVersion,
			repositoryId: definition.repositoryId,
		},
		position: position?.path ?? null,
		repository,
		edges: edges
			.map(({ kind, team, to, name, description, lead }) => ({
				kind,
				team,
				to,
				name,
				description,
				lead,
				target: position ? followEdge(db, position, { kind, team, to }) : null,
			}))
			.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
		servers: servers.toSorted((a, b) => a.assetId.localeCompare(b.assetId)),
		// An older Registry must fail its ordinary context comparison for this receipt.
		...(scripted && { protocol: "staging-release-script/v1" }),
	});
}

export function releaseTarget(trigger: { teamId: string | null; agentId: string | null }): string {
	return JSON.stringify({ teamId: trigger.teamId, agentId: trigger.agentId });
}

type ReleaseReceipt = typeof releaseReceipts.$inferSelect;

export function matchesScriptedExecution(
	db: Db,
	trigger: ReturnType<typeof triggerRow>,
	receipt: ReleaseReceipt,
): boolean {
	const execution = receipt.execution;
	if (
		!trigger ||
		trigger.id !== receipt.triggerId ||
		trigger.teamId !== null ||
		trigger.schedule !== null ||
		trigger.pullRequest ||
		trigger.mailIngress !== null ||
		!execution?.scripted ||
		trigger.agentId !== execution.agentId ||
		trigger.prompt !== execution.prompt ||
		releaseTarget(trigger) !== execution.target
	)
		return false;
	return releaseExecutionContext(db, execution.agentId, null, true) === execution.definition;
}

/** Atomic with the ordinary admission, and permanent across delivery pruning and moves. */
export function admitRelease(
	db: Db,
	trigger: NonNullable<ReturnType<typeof triggerRow>>,
	delivery: { id: string; body: string },
	scope: ReleasePilotScope,
	evidence: { version: string; digest: string },
	now: number,
	scripted = false,
): import("@gateweave/agents-model").TriggerReceipt {
	const key = and(
		eq(releaseReceipts.repository, scope.repository),
		eq(releaseReceipts.version, evidence.version),
	);
	const transport = db
		.select()
		.from(releaseTransportIds)
		.where(eq(releaseTransportIds.id, delivery.id))
		.get();
	if (
		transport &&
		(transport.triggerId !== trigger.id ||
			transport.repository !== scope.repository ||
			transport.version !== evidence.version)
	) {
		return { status: "refused", message: "This signed delivery ID belongs to another release" };
	}
	const receipt = db.select().from(releaseReceipts).where(key).get();
	if (receipt) {
		if (
			receipt.triggerId !== trigger.id ||
			receipt.sourceDigest !== evidence.digest ||
			receipt.flowRevision !== scope.flowRevision
		) {
			return {
				status: "refused",
				message: "This release has conflicting source or flow configuration",
			};
		}
		if (scripted && !receipt.execution?.scripted) {
			return {
				status: "refused",
				message:
					"This release was reserved by the ordinary pilot. Use a fresh release tag for the scripted pilot.",
			};
		}
		if (scripted && !matchesScriptedExecution(db, trigger, receipt)) {
			return { status: "refused", message: "The accepted release execution changed" };
		}
		if (
			!transport &&
			(db
				.select({ n: count() })
				.from(releaseTransportIds)
				.where(
					and(
						eq(releaseTransportIds.repository, scope.repository),
						eq(releaseTransportIds.version, evidence.version),
					),
				)
				.get()?.n ?? 0) >= 32
		) {
			return { status: "refused", message: "This release has too many signed delivery IDs" };
		}
		if (
			!transport &&
			db
				.select({ id: triggerDeliveries.id })
				.from(triggerDeliveries)
				.where(eq(triggerDeliveries.id, delivery.id))
				.get()
		) {
			return { status: "refused", message: "This delivery ID was already used" };
		}
		if (!transport)
			bindReleaseTransport(db, trigger.id, delivery.id, scope.repository, evidence.version);
		if (receipt.runId) return { status: "duplicate", runId: receipt.runId };
		if (!trigger.active) return { status: "refused", message: "The release trigger is paused" };
		const owner = db
			.select()
			.from(triggerDeliveries)
			.where(
				and(
					eq(triggerDeliveries.triggerId, trigger.id),
					eq(triggerDeliveries.id, receipt.deliveryId),
				),
			)
			.get();
		if (!owner) return { status: "refused", message: "The release reservation has no delivery" };
		const admission = admitDelivery(
			db,
			trigger,
			{ id: receipt.deliveryId, body: delivery.body },
			now,
			undefined,
			true,
			true,
		);
		return admission.status === "start" ? { ...admission, text: receipt.text } : admission;
	}
	const enrollment = releaseEnrollment(db, trigger.id);
	if (enrollment && !enrollment.execution) {
		return { status: "refused", message: "The enrolled release has no execution context" };
	}
	if (
		enrollment &&
		(enrollment.repository !== scope.repository ||
			enrollment.flowRevision !== scope.flowRevision ||
			enrollment.execution?.prompt !== trigger.prompt ||
			enrollment.execution?.target !== releaseTarget(trigger))
	) {
		return { status: "refused", message: "The enrolled release flow changed" };
	}
	if (
		(db
			.select({ n: count() })
			.from(releaseReceipts)
			.where(eq(releaseReceipts.triggerId, trigger.id))
			.get()?.n ?? 0) >= 32
	) {
		return { status: "refused", message: "The release pilot reached its fixture limit" };
	}
	if (scripted && trigger.teamId !== null) {
		return { status: "refused", message: "The scripted release requires a direct agent" };
	}
	const rootId = trigger.teamId ? teamLead(db, trigger.teamId)?.leadAgentId : trigger.agentId;
	const rootContext = rootId
		? releaseExecutionContext(
				db,
				rootId,
				trigger.teamId ? { path: [trigger.teamId], agentId: rootId } : null,
				scripted,
			)
		: null;
	if (!rootContext) {
		return { status: "refused", message: "The release pilot requires a direct destination" };
	}
	if (enrollment?.execution) {
		if (
			rootId !== enrollment.execution.agentId ||
			enrollment.execution.definition !==
				// Fresh scripted releases can enroll on an unchanged ordinary destination.
				(scripted && !enrollment.execution.scripted
					? releaseExecutionContext(db, rootId, null)
					: rootContext)
		) {
			return { status: "refused", message: "The enrolled release destination changed" };
		}
	}
	// An ordinary delivery may already own this raw ID before this trigger was enrolled.
	if (
		db
			.select({ id: triggerDeliveries.id })
			.from(triggerDeliveries)
			.where(eq(triggerDeliveries.id, delivery.id))
			.get()
	) {
		return { status: "refused", message: "This delivery ID was already used" };
	}
	const admission = admitDelivery(db, trigger, delivery, now, undefined, true);
	if (admission.status !== "start") return admission;
	const conversation = db
		.select({ agentId: conversations.agentId })
		.from(conversations)
		.where(eq(conversations.id, admission.conversationId))
		.get();
	const definition =
		conversation &&
		releaseExecutionContext(
			db,
			conversation.agentId,
			trigger.teamId ? { path: [trigger.teamId], agentId: conversation.agentId } : null,
			scripted,
		);
	if (!conversation || !definition) throw new Error("The accepted release lost its destination");
	const text = triggerMessage(trigger.prompt, delivery.body);
	bindReleaseTransport(db, trigger.id, delivery.id, scope.repository, evidence.version);
	db.insert(releaseReceipts)
		.values({
			repository: scope.repository,
			version: evidence.version,
			triggerId: trigger.id,
			deliveryId: delivery.id,
			sourceDigest: evidence.digest,
			flowRevision: scope.flowRevision,
			text,
			execution: {
				agentId: conversation.agentId,
				target: releaseTarget(trigger),
				prompt: trigger.prompt,
				definition,
				...(scripted && { scripted: true as const }),
			},
			runId: null,
		})
		.run();
	return { ...admission, text };
}

function bindReleaseTransport(
	db: Db,
	triggerId: string,
	id: string,
	repository: string,
	version: string,
): void {
	db.insert(releaseTransportIds).values({ triggerId, id, repository, version }).run();
}

/** A receipt is the durable enrollment fence, independent of the Worker's present setting. */
export function releaseEnrollment(db: Db, triggerId: string) {
	const receipts = db
		.select()
		.from(releaseReceipts)
		.where(eq(releaseReceipts.triggerId, triggerId))
		.all();
	return receipts.find(({ execution }) => execution?.scripted) ?? receipts[0] ?? null;
}

export function releaseReservation(db: Db, triggerId: string, deliveryId: string) {
	return (
		db
			.select()
			.from(releaseReceipts)
			.where(
				and(eq(releaseReceipts.triggerId, triggerId), eq(releaseReceipts.deliveryId, deliveryId)),
			)
			.get() ?? null
	);
}

/** An ordinary route cannot replay a canonical fixture or signed alias already bound here. */
export function releaseOrdinaryFence(
	db: Db,
	deliveryId: string,
	evidence: { version: string } | null,
): boolean {
	if (
		db
			.select({ id: releaseTransportIds.id })
			.from(releaseTransportIds)
			.where(eq(releaseTransportIds.id, deliveryId))
			.get()
	)
		return true;
	return (
		evidence !== null &&
		db
			.select({ version: releaseReceipts.version })
			.from(releaseReceipts)
			.where(
				and(
					eq(releaseReceipts.repository, "gateweave-fixture/mmo-71"),
					eq(releaseReceipts.version, evidence.version),
				),
			)
			.get() !== undefined
	);
}

// A null attempt ID belongs to a delivery accepted before attempt IDs were introduced.
const SUPERSEDED_ATTEMPT = "";

/** Signatures of one delivery looked at, at most: senders rotating secrets send two. */
const MAX_SIGNATURES = 5;

/**
 * When a per-issue trigger's conversation is still on a turn, how long its sender is asked to wait
 * before trying a delivery about that issue again.
 */
export const BUSY_RETRY_SECONDS = 60;

/** Where a trigger's secret is sealed. */
export function triggerPlace(triggerId: string): string {
	return `trigger:${triggerId}`;
}

/** A new secret, as Standard Webhooks writes them: `whsec_` and 32 random bytes in base64. */
export function newTriggerSecret(): string {
	let binary = "";
	for (const byte of crypto.getRandomValues(new Uint8Array(32)))
		binary += String.fromCharCode(byte);
	return `${TRIGGER_SECRET_PREFIX}${btoa(binary)}`;
}

/** The start of a secret, which pages show to tell secrets apart. */
export function secretStartOf(secret: string): string {
	return secret.slice(0, TRIGGER_SECRET_PREFIX.length + 4);
}

/**
 * Whether a delivery is signed with `secret`, per Standard Webhooks: an HMAC-SHA256 of
 * `id.timestamp.body` under the secret's key, among the `v1,` signatures of the header, with a
 * timestamp near `now`. WebCrypto's `verify` compares in constant time.
 */
export async function verifyDelivery(
	secret: string,
	headers: TriggerHeaders,
	body: string | Uint8Array,
	now: number,
): Promise<boolean> {
	if (!/^\d{1,12}$/.test(headers.timestamp)) return false;
	if (Math.abs(now / 1000 - Number(headers.timestamp)) > TRIGGER_LIMITS.toleranceSeconds) {
		return false;
	}
	const raw = fromBase64(secret.slice(TRIGGER_SECRET_PREFIX.length));
	if (!secret.startsWith(TRIGGER_SECRET_PREFIX) || !raw) return false;
	const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
		"verify",
	]);
	const encoder = new TextEncoder();
	const prefix = encoder.encode(`${headers.id}.${headers.timestamp}.`);
	const payload = typeof body === "string" ? encoder.encode(body) : body;
	const signed = new Uint8Array(prefix.length + payload.length);
	signed.set(prefix);
	signed.set(payload, prefix.length);
	const candidates = headers.signature.split(" ").slice(0, MAX_SIGNATURES);
	for (const candidate of candidates) {
		const [version, signature] = candidate.split(",");
		const bytes = version === "v1" && signature ? fromBase64(signature) : null;
		if (bytes && (await crypto.subtle.verify("HMAC", key, bytes, signed))) return true;
	}
	return false;
}

/** The workspace's triggers, the newest first, with their latest deliveries; or one target's. */
export function listTriggers(db: Db, target?: TriggerTarget): TriggerEntry[] {
	const rows = selectTriggers(db)
		.where(
			target === undefined
				? undefined
				: target.kind === "agent"
					? eq(triggers.agentId, target.agentId)
					: eq(triggers.teamId, target.teamId),
		)
		.orderBy(desc(triggers.createdAt))
		.all();
	return rows.map((row) => ({
		...toTrigger(row),
		deliveries: latestDeliveries(db, row.trigger.id),
	}));
}

export function getTrigger(db: Db, id: string): Trigger | null {
	const row = selectTriggers(db).where(eq(triggers.id, id)).get();
	return row ? toTrigger(row) : null;
}

/** The trigger this filled form of this person's already made, if it made one and it is there. */
export function triggerOfForm(db: Db, createdBy: string, formKey: string): Trigger | null {
	const row = db
		.select({ id: triggers.id })
		.from(triggers)
		.where(and(eq(triggers.createdBy, createdBy), eq(triggers.formKey, formKey)))
		.get();
	return row ? getTrigger(db, row.id) : null;
}

/** The trigger's row, secret and all, for the registry alone. */
export function triggerRow(db: Db, id: string) {
	return db.select().from(triggers).where(eq(triggers.id, id)).get() ?? null;
}

/**
 * Why a trigger cannot start `target` now, if it cannot: an agent must be a live agent run by
 * Gateweave, and a team must have a lead that is one.
 */
export function targetRefusal(db: Db, target: TriggerTarget): string | null {
	if (target.kind === "team") {
		const team = teamLead(db, target.teamId);
		if (!team) return "That team was deleted";
		return runnable(db, team.leadAgentId) ? null : `The lead of ${team.name} was removed`;
	}
	return runnable(db, target.agentId) ? null : "That agent was removed or is not run by Gateweave";
}

/**
 * Why a pull request trigger could not start a review of `target`, if it could not: a review runs
 * on Gateweave's own loop, in a sandbox, so an agent without one would fail every review it was
 * given. Checked when the trigger is made; `beginReviewTurn` checks again, since an agent may change.
 */
export function reviewTargetRefusal(db: Db, target: TriggerTarget): string | null {
	const agentId =
		target.kind === "team" ? teamLead(db, target.teamId)?.leadAgentId : target.agentId;
	if (agentId === undefined) return null;
	const agent = db
		.select({
			name: agents.name,
			sandbox: agentDefinitions.sandbox,
			engine: agentDefinitions.engine,
			memory: agentDefinitions.memory,
		})
		.from(agents)
		.innerJoin(agentDefinitions, eq(agentDefinitions.agentId, agents.id))
		.where(eq(agents.id, agentId))
		.get();
	if (!agent) return null;
	if (agent.engine !== "gateweave") {
		return `${agent.name} does not run on Gateweave's own loop, which a review agent must`;
	}
	if (!agent.sandbox) {
		return `${agent.name} has no sandbox: turn its sandbox on, so it can review pull requests`;
	}
	return agent.memory
		? `${agent.name} has memory on: turn memory off, so review runs stay confined to the pull request`
		: null;
}

/** Why the workspace cannot have another trigger, if it has as many as it may. */
export function triggerCapRefusal(db: Db): string | null {
	const existing = db.select({ n: count() }).from(triggers).get()?.n ?? 0;
	return existing >= TRIGGER_LIMITS.perWorkspace
		? `A workspace can have up to ${TRIGGER_LIMITS.perWorkspace} triggers`
		: null;
}

/** Adds a trigger with its secret sealed, unless the workspace has as many as it may. */
export function insertTrigger(
	db: Db,
	row: {
		id: string;
		name: string;
		prompt: string;
		target: TriggerTarget;
		perDay: number;
		events: string[] | null;
		label: string | null;
		assignee: string | null;
		assigneeName: string | null;
		perIssue: boolean;
		schedule: TriggerSchedule | null;
		pullRequest?: boolean;
		mailIngress?: MailIngressPin;
		sealed: string;
		secretStart: string;
		createdBy: string;
		formKey?: string | undefined;
	},
	now: number,
): Trigger | { refused: string } {
	const full = triggerCapRefusal(db);
	if (full) return { refused: full };
	const mail = row.mailIngress !== undefined;
	if (
		mail &&
		db.select({ id: triggers.id }).from(triggers).where(isNotNull(triggers.mailIngress)).get()
	) {
		return { refused: "This workspace already has a Mail receiver" };
	}
	const refusal =
		targetRefusal(db, row.target) ??
		(row.pullRequest === true ? reviewTargetRefusal(db, row.target) : null);
	if (refusal) return { refused: refusal };
	const { target, ...rest } = row;
	// A pull request trigger starts on pull requests alone, as a schedule's starts on its time.
	const pullRequest = row.pullRequest === true;
	db.insert(triggers)
		.values({
			...rest,
			agentId: target.kind === "agent" ? target.agentId : null,
			teamId: target.kind === "team" ? target.teamId : null,
			active: !mail,
			...(mail && { secretStart: "" }),
			prompt: mail ? MAIL_INGRESS_PROMPT : rest.prompt,
			// A scheduled trigger has no label or assignee, as it has no event types, and its runs are
			// about no issue.
			label: row.schedule || pullRequest || mail ? null : row.label,
			assignee: row.schedule || pullRequest || mail ? null : row.assignee,
			assigneeName:
				row.schedule || pullRequest || mail || row.assignee === null ? null : row.assigneeName,
			events: mail ? [MAIL_RECEIVED] : pullRequest ? null : row.events,
			perIssue: row.schedule || pullRequest || mail ? false : row.perIssue,
			schedule: pullRequest ? null : row.schedule,
			pullRequest,
			nextRunAt: !pullRequest && row.schedule ? nextScheduledRun(row.schedule, now) : null,
			createdAt: now,
			updatedAt: now,
		})
		.run();
	const trigger = getTrigger(db, row.id);
	if (!trigger) throw new Error("A trigger just added is missing");
	return trigger;
}

export function updateTrigger(
	db: Db,
	id: string,
	patch: {
		name?: string;
		prompt?: string;
		perDay?: number;
		events?: string[] | null;
		label?: string | null;
		assignee?: string | null;
		assigneeName?: string | null;
		perIssue?: boolean;
		schedule?: TriggerSchedule | null;
		active?: boolean;
	},
	now: number,
): Trigger | null {
	const current = db
		.select({
			schedule: triggers.schedule,
			active: triggers.active,
			assignee: triggers.assignee,
			pullRequest: triggers.pullRequest,
			mailIngress: triggers.mailIngress,
			secretStart: triggers.secretStart,
		})
		.from(triggers)
		.where(eq(triggers.id, id))
		.get();
	if (!current) return null;
	// A name is of the member the trigger takes: with none there is no name, and another member has
	// none until one is given or an event names them.
	const assignee = patch.assignee === undefined ? current.assignee : patch.assignee;
	const renamed =
		assignee === null
			? { assigneeName: null }
			: assignee !== current.assignee
				? { assigneeName: patch.assigneeName ?? null }
				: {};
	// A pull request trigger has no schedule to give it.
	const mail = current.mailIngress !== null;
	if (mail && patch.active && !current.secretStart) {
		throw new Error("Install the Mail sender secret before turning on this receiver");
	}
	const schedule =
		current.pullRequest || mail
			? null
			: patch.schedule === undefined
				? current.schedule
				: patch.schedule;
	const active = patch.active ?? current.active;
	// A schedule given, changed or resumed counts from now: a resumed one does not run at once for
	// a time it missed while paused.
	const timing =
		patch.schedule === undefined && patch.active === undefined
			? {}
			: {
					nextRunAt: active && schedule ? nextScheduledRun(schedule, now) : null,
					scheduleError: null,
				};
	// A schedule's runs all start the same way, so it has no event types, label or assignee, and
	// they are about no issue.
	const webhookOnly =
		schedule || current.pullRequest || mail
			? {
					events: mail ? [MAIL_RECEIVED] : null,
					label: null,
					assignee: null,
					assigneeName: null,
					perIssue: false,
				}
			: {};
	db.update(triggers)
		.set({
			...patch,
			...renamed,
			...timing,
			...webhookOnly,
			...(current.pullRequest || mail ? { schedule: null } : {}),
			...(mail ? { prompt: MAIL_INGRESS_PROMPT } : {}),
			updatedAt: now,
		})
		.where(eq(triggers.id, id))
		.run();
	return getTrigger(db, id);
}

export function replaceSecret(
	db: Db,
	id: string,
	sealed: string,
	secretStart: string,
	now: number,
	pause = false,
): Trigger | null {
	const updated = db
		.update(triggers)
		.set({ sealed, secretStart, updatedAt: now, ...(pause && { active: false }) })
		.where(eq(triggers.id, id))
		.returning({ id: triggers.id })
		.get();
	return updated ? getTrigger(db, id) : null;
}

/**
 * Deletes a trigger and what came to it. The conversations and runs it started stay, as a person's
 * do when a team they talked to is deleted.
 */
export function deleteTrigger(db: Db, id: string): boolean {
	releaseReviews(db, [id]);
	db.delete(triggerDeliveries).where(eq(triggerDeliveries.triggerId, id)).run();
	const deleted = db
		.delete(triggers)
		.where(eq(triggers.id, id))
		.returning({ id: triggers.id })
		.get();
	return deleted !== undefined;
}

/** Deletes a team's triggers, as the team is deleted. */
export function deleteTeamTriggers(db: Db, teamId: string): void {
	deleteTriggers(
		db,
		db
			.select({ id: triggers.id })
			.from(triggers)
			.where(eq(triggers.teamId, teamId))
			.all()
			.map((row) => row.id),
	);
}

/** Deletes an agent's triggers, as the agent is removed. */
export function deleteAgentTriggers(db: Db, agentId: string): void {
	deleteTriggers(
		db,
		db
			.select({ id: triggers.id })
			.from(triggers)
			.where(eq(triggers.agentId, agentId))
			.all()
			.map((row) => row.id),
	);
}

/** The name `registry_passes` keeps `deleteRemovedAgentTriggers` under (see `passes.ts`). */
export const DELETE_REMOVED_AGENT_TRIGGERS = "delete-removed-agent-triggers";

/** Deletes the triggers that agents removed before their removal took them along left behind. */
export function deleteRemovedAgentTriggers(db: Db): void {
	deleteTriggers(
		db,
		db
			.select({ id: triggers.id })
			.from(triggers)
			.innerJoin(agents, eq(agents.id, triggers.agentId))
			.where(isNotNull(agents.removedAt))
			.all()
			.map((row) => row.id),
	);
}

function deleteTriggers(db: Db, ids: string[]): void {
	if (ids.length === 0) return;
	releaseReviews(db, ids);
	db.delete(triggerDeliveries).where(inArray(triggerDeliveries.triggerId, ids)).run();
	db.delete(triggers).where(inArray(triggers.id, ids)).run();
}

/** Active scheduled triggers whose next run is due. */
export function dueSchedules(db: Db, now: number) {
	return db
		.select()
		.from(triggers)
		.where(and(eq(triggers.active, true), lte(triggers.nextRunAt, now)))
		.all();
}

/** When the next scheduled run is due, of any active trigger; null when none is. */
export function nextScheduleAt(db: Db): number | null {
	return (
		db
			.select({ at: min(triggers.nextRunAt) })
			.from(triggers)
			.where(eq(triggers.active, true))
			.get()?.at ?? null
	);
}

/** What a schedule's run came to: started, with its message, or what `admitDelivery` said. */
export type ScheduledAdmission =
	| Exclude<Admission, { status: "start" }>
	| { status: "start"; conversationId: string; text: string; attemptId: string };

/**
 * Admits the run a schedule is due for, as a webhook's delivery is, with the time it was due as
 * the delivery's id, so an alarm run twice starts it once. The next run counts from now: a
 * schedule the alarm reached late runs once, not once for each time it missed.
 */
export function admitScheduledRun(
	db: Db,
	trigger: NonNullable<ReturnType<typeof triggerRow>>,
	now: number,
): ScheduledAdmission {
	const { schedule, nextRunAt } = trigger;
	if (!schedule || nextRunAt === null) return { status: "skipped" };
	const body = scheduleEvent(schedule, nextRunAt);
	const admitted = admitDelivery(db, trigger, { id: `schedule:${nextRunAt}`, body }, now);
	db.update(triggers)
		.set({ nextRunAt: nextScheduledRun(schedule, now), scheduleError: null })
		.where(eq(triggers.id, trigger.id))
		.run();
	if (admitted.status !== "start") return admitted;
	return { ...admitted, text: triggerMessage(trigger.prompt, body) };
}

/**
 * Notes on a trigger that the run it was due for could not be admitted, and moves it to its next
 * time. A schedule whose next time cannot be told is tried again in a day.
 */
export function noteScheduleFailed(
	db: Db,
	trigger: NonNullable<ReturnType<typeof triggerRow>>,
	now: number,
): void {
	let nextRunAt = now + 24 * 60 * 60_000;
	try {
		if (trigger.schedule) nextRunAt = nextScheduledRun(trigger.schedule, now) ?? nextRunAt;
	} catch {
		// The day stands.
	}
	db.update(triggers)
		.set({
			nextRunAt,
			scheduleError:
				"The last scheduled run could not be admitted. It is tried again at its next time.",
		})
		.where(eq(triggers.id, trigger.id))
		.run();
}

/**
 * Keeps the name of a trigger's assignee as Track has it: a signed event about an issue assigned
 * to them names them, whether or not it starts a run. So a trigger made before names were kept
 * gets one, and a rename in Track shows here.
 */
function learnAssigneeName(
	db: Db,
	trigger: NonNullable<ReturnType<typeof triggerRow>>,
	body: string,
): void {
	if (trigger.assignee === null) return;
	const name = assigneeNameOf(trigger.assignee, body);
	if (name === null || name === trigger.assigneeName) return;
	// Track renamed them, not the trigger's owner, so the trigger counts as unchanged.
	db.update(triggers)
		.set({ assigneeName: name })
		.where(and(eq(triggers.id, trigger.id), eq(triggers.assignee, trigger.assignee)))
		.run();
}

/** What `admitDelivery` decided, before the message is made. */
export type Admission =
	| { status: "start"; conversationId: string; attemptId: string }
	| { status: "duplicate"; runId: string | null }
	| { status: "starting"; retryAfter: number }
	| { status: "skipped" }
	| { status: "limited"; retryAfter: number; message: string }
	| { status: "refused"; message: string };

/** Called in the same transaction that opens Mail's delivery and its conversation. */
export function admitMailDelivery(
	db: Db,
	trigger: NonNullable<ReturnType<typeof triggerRow>>,
	delivery: { id: string; body: string },
	now: number,
): Admission {
	db.delete(mailIngressReceipts).where(lt(mailIngressReceipts.expiresAt, now)).run();
	const before = db
		.select()
		.from(mailIngressReceipts)
		.where(eq(mailIngressReceipts.id, delivery.id))
		.get();
	if (before?.attemptId === null) {
		const run =
			before.runId !== null
				? db.select({ id: runs.id }).from(runs).where(eq(runs.id, before.runId)).get()
				: null;
		return { status: "duplicate", runId: run?.id ?? null };
	}
	const admitted = admitDelivery(db, trigger, delivery, now);
	if (admitted.status === "start" || admitted.status === "skipped") {
		const attemptId = admitted.status === "start" ? admitted.attemptId : null;
		db.insert(mailIngressReceipts)
			.values({ id: delivery.id, attemptId, expiresAt: now + MAIL_INGRESS_WINDOW_MS })
			.onConflictDoUpdate({ target: mailIngressReceipts.id, set: { attemptId } })
			.run();
	}
	return admitted;
}

/** A superseded or expired reservation cannot begin a run. */
export function currentMailReservation(db: Db, delivery: TriggerDeliveryRow, now: number): boolean {
	return (
		delivery.attemptId !== null &&
		db
			.select({ id: mailIngressReceipts.id })
			.from(mailIngressReceipts)
			.where(
				and(
					eq(mailIngressReceipts.id, delivery.id),
					eq(mailIngressReceipts.attemptId, delivery.attemptId),
					gte(mailIngressReceipts.expiresAt, now),
				),
			)
			.get() !== undefined
	);
}

/** The receipt and run commit together, even though neither owns the other's lifetime. */
export function settleMailReservation(db: Db, delivery: TriggerDeliveryRow, runId: string): void {
	if (delivery.attemptId === null) throw new Error("The Mail admission has no attempt");
	const settled = db
		.update(mailIngressReceipts)
		.set({ runId, attemptId: null })
		.where(
			and(
				eq(mailIngressReceipts.id, delivery.id),
				eq(mailIngressReceipts.attemptId, delivery.attemptId),
			),
		)
		.returning({ id: mailIngressReceipts.id })
		.get();
	if (!settled) throw new Error("The Mail admission could not be settled");
}

/** A delivery with a release receipt stays past its time: the release is recovered from it. */
const withoutReleaseReceipt = (db: Db) =>
	notExists(
		db
			.select({ id: releaseReceipts.deliveryId })
			.from(releaseReceipts)
			.where(
				and(
					eq(releaseReceipts.triggerId, triggerDeliveries.triggerId),
					eq(releaseReceipts.deliveryId, triggerDeliveries.id),
				),
			),
	);

/** One trigger's oldest deliveries that may go, read through the index on their time. */
const oldestDeliveries = (db: Db, triggerId: string, limit: number) =>
	db
		.select({ id: triggerDeliveries.id, receivedAt: triggerDeliveries.receivedAt })
		.from(triggerDeliveries)
		.where(and(eq(triggerDeliveries.triggerId, triggerId), withoutReleaseReceipt(db)))
		.orderBy(triggerDeliveries.receivedAt)
		.limit(limit)
		.all();

/**
 * Deletes deliveries past their time for every trigger, one batch a call. A new delivery clears its
 * own trigger's; this is for the trigger that receives nothing more.
 */
export function sweepTriggerDeliveries(db: Db, now: number): void {
	let left = DELIVERY_SWEEP_BATCH;
	for (const { id: triggerId } of db.select({ id: triggers.id }).from(triggers).all()) {
		const due = oldestDeliveries(db, triggerId, left).filter(
			(delivery) => delivery.receivedAt < now - DELIVERY_RETENTION,
		);
		if (due.length === 0) continue;
		db.delete(triggerDeliveries)
			.where(
				and(
					eq(triggerDeliveries.triggerId, triggerId),
					inArray(
						triggerDeliveries.id,
						due.map((delivery) => delivery.id),
					),
				),
			)
			.run();
		left -= due.length;
		if (left === 0) return;
	}
}

/** When the next delivery is past its time, or null when none ever will be. */
export function nextDeliverySweepAt(db: Db): number | null {
	let next: number | null = null;
	for (const { id } of db.select({ id: triggers.id }).from(triggers).all()) {
		const oldest = oldestDeliveries(db, id, 1)[0]?.receivedAt;
		// One past the age, since the sweep takes only what is older.
		if (oldest === undefined) continue;
		const at = oldest + DELIVERY_RETENTION + 1;
		next = next === null ? at : Math.min(next, at);
	}
	return next;
}

/**
 * Decides what a signed delivery does, and records it under its `webhook-id`. A retry of one that
 * started a run, or was skipped, starts nothing; one whose run is starting is asked to come back,
 * since that run may still fail to begin; one that was over a limit or could not begin is tried
 * again. Within the limits, it opens the delivery's conversation, whose run the runtime begins
 * next. A per-issue trigger takes the conversation it keeps for the event's issue instead, when
 * it has one, and asks the sender to come back while that conversation is on a turn: one
 * conversation takes one turn at a time.
 */
export function admitDelivery(
	db: Db,
	trigger: NonNullable<ReturnType<typeof triggerRow>>,
	delivery: { id: string; body: string },
	now: number,
	reporting?: { runsPage: string | null; collect: (report: TrackReport) => void },
	preserveConversation = false,
	recovery = false,
): Admission {
	db.delete(triggerDeliveries)
		.where(
			and(
				eq(triggerDeliveries.triggerId, trigger.id),
				lt(triggerDeliveries.receivedAt, now - DELIVERY_RETENTION),
				withoutReleaseReceipt(db),
			),
		)
		.run();
	const earlier = db
		.select()
		.from(triggerDeliveries)
		.where(and(eq(triggerDeliveries.triggerId, trigger.id), eq(triggerDeliveries.id, delivery.id)))
		.get();
	const recoveringRelease = recovery && earlier !== undefined;
	if (earlier) {
		if (earlier.status === "started" || earlier.status === "skipped") {
			return { status: "duplicate", runId: earlier.runId };
		}
		if (earlier.status === "accepted" && earlier.receivedAt > now - ACCEPT_TIMEOUT) {
			return {
				status: "starting",
				retryAfter: secondsUntil(earlier.receivedAt + ACCEPT_TIMEOUT, now),
			};
		}
		// The conversation opened for it had no run, so the retry opens another in its place. One a
		// per-issue trigger kept, with runs of earlier deliveries, stays.
		const pending = earlier.conversationId && deliveryOf(db, earlier.conversationId);
		if (
			!preserveConversation &&
			earlier.conversationId !== null &&
			earlier.runId === null &&
			(!pending || pending.id === earlier.id) &&
			!hasRuns(db, earlier.conversationId)
		) {
			db.delete(conversations).where(eq(conversations.id, earlier.conversationId)).run();
		}
	}
	const event = eventType(delivery.body);
	learnAssigneeName(db, trigger, delivery.body);
	const record = (
		status: TriggerDelivery["status"],
		values: {
			error?: string;
			conversationId?: string;
			attemptId?: string;
			trackReport?: TrackReservation;
		} = {},
	) => {
		const row = {
			status,
			event,
			conversationId: values.conversationId ?? null,
			runId: null,
			error: values.error ?? null,
			attemptId: values.attemptId ?? null,
			trackReport: values.trackReport ?? null,
			receivedAt: now,
		};
		db.insert(triggerDeliveries)
			.values({ triggerId: trigger.id, id: delivery.id, ...row })
			.onConflictDoUpdate({
				target: [triggerDeliveries.triggerId, triggerDeliveries.id],
				set: row,
			})
			.run();
	};

	if (!recoveringRelease && !trigger.active) {
		record("skipped", { error: "The trigger was paused" });
		return { status: "skipped" };
	}
	if (!recoveringRelease && trigger.events && !(event && trigger.events.includes(event))) {
		const wanted = trigger.events.join(", ");
		record("skipped", {
			error: event
				? `It starts runs on ${wanted} only, not ${event}`
				: `It starts runs on ${wanted} only, and the event has no type`,
		});
		return { status: "skipped" };
	}
	const unlabeled =
		recoveringRelease || trigger.label === null ? null : labelSkip(trigger.label, delivery.body);
	if (unlabeled) {
		record("skipped", { error: unlabeled });
		return { status: "skipped" };
	}
	const unassigned =
		recoveringRelease || trigger.assignee === null
			? null
			: assigneeSkip(trigger.assignee, delivery.body);
	if (unassigned) {
		record("skipped", { error: unassigned });
		return { status: "skipped" };
	}
	const targetForReport =
		reporting && trackRunTarget(db, trigger, delivery.body, reporting.runsPage);
	const previous = earlier?.trackReport;
	const sameReport =
		targetForReport && previous && sameTrackIssue(targetForReport, previous.target);
	const reservation = targetForReport
		? sameReport
			? previous.refused
				? { ...previous, target: targetForReport }
				: previous
			: { target: targetForReport, key: crypto.randomUUID(), queuedAt: now, refused: false }
		: undefined;
	const decline = (status: "limited" | "failed", error: string, refusal: TrackRefusal) => {
		if (reservation && !reservation.refused) {
			reporting?.collect(
				trackRefusalReport(
					reservation,
					refusal,
					now,
					refusal === "budget-limit" ? error : undefined,
				),
			);
		}
		record(status, {
			error,
			conversationId: preserveConversation ? (earlier?.conversationId ?? undefined) : undefined,
			trackReport: reservation && { ...reservation, refused: true },
		});
	};
	const accept = (conversationId: string): Admission => {
		const attemptId = crypto.randomUUID();
		// An expired admission may still have a callback in flight. Keep its count and
		// reservation, but only this admission can now begin a turn in the conversation.
		db.update(triggerDeliveries)
			.set({ attemptId: SUPERSEDED_ATTEMPT })
			.where(
				and(
					eq(triggerDeliveries.conversationId, conversationId),
					eq(triggerDeliveries.status, "accepted"),
				),
			)
			.run();
		record("accepted", { conversationId, attemptId, trackReport: reservation });
		if (reservation && !reservation.refused && reservation !== previous) {
			reporting?.collect(trackQueuedReport(reservation));
		}
		return { status: "start", conversationId, attemptId };
	};
	const limited = limitOf(db, trigger, now, recoveringRelease ? delivery.id : undefined);
	if (limited) {
		const { reason, ...receipt } = limited;
		decline("limited", receipt.message, reason);
		return { status: "limited", ...receipt };
	}
	const target: TriggerTarget = trigger.teamId
		? { kind: "team", teamId: trigger.teamId }
		: { kind: "agent", agentId: trigger.agentId ?? "" };
	const refusal = targetRefusal(db, target);
	const answers =
		target.kind === "team" ? teamLead(db, target.teamId)?.leadAgentId : target.agentId;
	if (refusal || !answers) {
		const message = refusal ?? "Nobody can answer this trigger";
		decline("failed", message, "unavailable");
		return { status: "refused", message };
	}
	const issue = trigger.perIssue ? issueOfEvent(delivery.body) : null;
	const kept = issue && keptConversation(db, trigger.id, issue.subject);
	if (kept) {
		if (onTurn(db, kept, now)) {
			const message = "The agent is still on its last turn about this issue";
			decline("limited", message, "waiting-for-slot");
			return { status: "limited", retryAfter: BUSY_RETRY_SECONDS, message };
		}
		db.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, kept)).run();
		return accept(kept);
	}
	if (preserveConversation && earlier?.conversationId && !hasRuns(db, earlier.conversationId)) {
		return accept(earlier.conversationId);
	}
	const conversationId = crypto.randomUUID();
	db.insert(conversations)
		.values({
			id: conversationId,
			agentId: answers,
			startedBy: triggerStarter(trigger.id),
			teamId: target.kind === "team" ? target.teamId : null,
			rootId: null,
			triggerId: trigger.id,
			issue: issue?.subject ?? null,
			// A per-issue conversation goes on past this event, so it is named for the issue.
			title: issue?.key
				? `${trigger.name}: ${issue.key}`
				: event && event !== SCHEDULE_EVENT
					? `${trigger.name}: ${event}`
					: trigger.name,
			createdAt: now,
			updatedAt: now,
		})
		.run();
	return accept(conversationId);
}

/**
 * The delivery whose run is about to begin in a trigger's conversation: the one it was opened
 * for, or a later one about the same issue. Null once that run began or could not.
 */
export function deliveryOf(db: Db, conversationId: string, attemptId?: string | null) {
	return (
		db
			.select()
			.from(triggerDeliveries)
			.where(
				and(
					eq(triggerDeliveries.conversationId, conversationId),
					eq(triggerDeliveries.status, "accepted"),
					attemptId === undefined
						? or(
								isNull(triggerDeliveries.attemptId),
								ne(triggerDeliveries.attemptId, SUPERSEDED_ATTEMPT),
							)
						: attemptId === null
							? isNull(triggerDeliveries.attemptId)
							: eq(triggerDeliveries.attemptId, attemptId),
				),
			)
			.orderBy(desc(triggerDeliveries.receivedAt))
			.get() ?? null
	);
}

/** The conversation a per-issue trigger keeps for an issue, if it has one that was not deleted. */
function keptConversation(db: Db, triggerId: string, issue: string): string | null {
	return (
		db
			.select({ id: conversations.id })
			.from(conversations)
			.where(and(eq(conversations.triggerId, triggerId), eq(conversations.issue, issue)))
			.orderBy(desc(conversations.createdAt))
			.get()?.id ?? null
	);
}

/**
 * Whether a conversation is on a turn: a run of it is going, or a delivery's run is about to
 * begin in it. A run older than any turn was cut short and does not count, nor does a delivery
 * that was taken but never began, as when the Worker stopped in between.
 */
export function onTurn(db: Db, conversationId: string, now: number): boolean {
	const running = db
		.select({ id: runs.id })
		.from(runs)
		.where(
			and(
				eq(runs.conversationId, conversationId),
				eq(runs.status, "running"),
				gt(runs.startedAt, now - RUN_TIMEOUT),
			),
		)
		.get();
	if (running) return true;
	const starting = db
		.select({ id: triggerDeliveries.id })
		.from(triggerDeliveries)
		.where(
			and(
				eq(triggerDeliveries.conversationId, conversationId),
				eq(triggerDeliveries.status, "accepted"),
				gte(triggerDeliveries.receivedAt, now - ACCEPT_TIMEOUT),
			),
		)
		.get();
	return starting !== undefined;
}

function hasRuns(db: Db, conversationId: string): boolean {
	const run = db
		.select({ id: runs.id })
		.from(runs)
		.where(eq(runs.conversationId, conversationId))
		.get();
	return run !== undefined;
}

/** Notes that a delivery's run began, or why it could not. */
export function settleDelivery(
	db: Db,
	delivery: TriggerDeliveryRow,
	outcome: { runId: string } | { error: string },
): void {
	db.update(triggerDeliveries)
		.set(
			"runId" in outcome
				? {
						status: "started",
						runId: outcome.runId,
						error: null,
						trackReport: delivery.trackReport,
					}
				: {
						status: "failed",
						error: outcome.error,
						trackReport: delivery.trackReport && { ...delivery.trackReport, refused: true },
					},
		)
		.where(
			and(
				eq(triggerDeliveries.triggerId, delivery.triggerId),
				eq(triggerDeliveries.id, delivery.id),
			),
		)
		.run();
	if ("runId" in outcome) {
		db.update(releaseReceipts)
			.set({ runId: outcome.runId })
			.where(
				and(
					eq(releaseReceipts.triggerId, delivery.triggerId),
					eq(releaseReceipts.deliveryId, delivery.id),
					isNull(releaseReceipts.runId),
				),
			)
			.run();
	}
}

export function trackQueuedReport(reservation: TrackReservation): TrackReport {
	return {
		target: reservation.target,
		key: reservation.key,
		sentAt: reservation.queuedAt,
		phase: { state: "queued" },
	};
}

export function trackRefusalReport(
	reservation: TrackReservation,
	refusal: TrackRefusal,
	now: number,
	detail?: string,
): TrackReport {
	return {
		target: reservation.target,
		key: reservation.key,
		sentAt: Math.max(now, reservation.queuedAt + 1),
		phase: { state: "failed", refusal, ...(detail && { detail }) },
	};
}

/**
 * Whether one more run would take the trigger over its runs per minute or per day, and if so when
 * there is room again. Runs that began count, and those about to.
 */
function limitOf(
	db: Db,
	trigger: { id: string; perDay: number },
	now: number,
	excludeId?: string,
): { retryAfter: number; message: string; reason: TrackRefusal } | null {
	const counted = (since: number) =>
		db
			.select({ n: count(), oldest: min(triggerDeliveries.receivedAt) })
			.from(triggerDeliveries)
			.where(
				and(
					eq(triggerDeliveries.triggerId, trigger.id),
					inArray(triggerDeliveries.status, ["accepted", "started"]),
					gte(triggerDeliveries.receivedAt, since),
					excludeId === undefined ? undefined : ne(triggerDeliveries.id, excludeId),
				),
			)
			.get();
	const minute = counted(now - MINUTE);
	if ((minute?.n ?? 0) >= TRIGGER_LIMITS.perMinute) {
		return {
			reason: "waiting-for-slot",
			retryAfter: secondsUntil((minute?.oldest ?? now) + MINUTE, now),
			message: `The trigger started ${TRIGGER_LIMITS.perMinute} runs in the last minute`,
		};
	}
	const day = counted(now - DAY);
	if ((day?.n ?? 0) >= trigger.perDay) {
		return {
			reason: "budget-limit",
			retryAfter: secondsUntil((day?.oldest ?? now) + DAY, now),
			message: `The trigger started its ${trigger.perDay} ${trigger.perDay === 1 ? "run" : "runs"} for the day`,
		};
	}
	return null;
}

function secondsUntil(at: number, now: number): number {
	return Math.max(1, Math.ceil((at - now) / 1000));
}

function runnable(db: Db, agentId: string): boolean {
	return (
		db
			.select({ id: agents.id })
			.from(agents)
			.innerJoin(agentDefinitions, eq(agentDefinitions.agentId, agents.id))
			.where(and(eq(agents.id, agentId), isNull(agents.removedAt)))
			.get() !== undefined
	);
}

function latestDeliveries(db: Db, triggerId: string): TriggerDelivery[] {
	const rows = db
		.select({
			id: triggerDeliveries.id,
			triggerId: triggerDeliveries.triggerId,
			status: triggerDeliveries.status,
			event: triggerDeliveries.event,
			runId: triggerDeliveries.runId,
			error: triggerDeliveries.error,
			receivedAt: triggerDeliveries.receivedAt,
			trackReport: triggerDeliveries.trackReport,
		})
		.from(triggerDeliveries)
		.where(eq(triggerDeliveries.triggerId, triggerId))
		.orderBy(desc(triggerDeliveries.receivedAt))
		.limit(TRIGGER_LIMITS.shownDeliveries)
		.all();
	const undelivered = undeliveredTrackReports(
		db,
		rows.flatMap((row) => (row.trackReport ? [row.trackReport.key] : [])),
	);
	return rows.map(({ trackReport, ...delivery }) =>
		trackReport && undelivered.has(trackReport.key)
			? { ...delivery, reportUndelivered: true }
			: delivery,
	);
}

function selectTriggers(db: Db) {
	return db
		.select({
			trigger: triggers,
			agentName: agents.name,
			agentRemovedAt: agents.removedAt,
			teamName: teams.name,
		})
		.from(triggers)
		.leftJoin(agents, eq(agents.id, triggers.agentId))
		.leftJoin(teams, eq(teams.id, triggers.teamId))
		.$dynamic();
}

function toTrigger({
	trigger,
	agentName,
	agentRemovedAt,
	teamName,
}: {
	trigger: typeof triggers.$inferSelect;
	agentName: string | null;
	agentRemovedAt: number | null;
	teamName: string | null;
}): Trigger {
	const { agentId, teamId, sealed: _, createdBy: __, formKey: ___, mailIngress, ...rest } = trigger;
	const target: TriggerTarget = teamId
		? { kind: "team", teamId }
		: { kind: "agent", agentId: agentId ?? "" };
	const targetName = teamId ? teamName : agentRemovedAt === null ? agentName : null;
	return { ...rest, target, targetName, ...(mailIngress && { mailIngress }) };
}

/** Standard or URL-safe base64, padded or not; null when it is not base64. */
function fromBase64(text: string): Uint8Array<ArrayBuffer> | null {
	const standard = text.trim().replaceAll("-", "+").replaceAll("_", "/").replace(/=+$/, "");
	if (standard.length === 0 || !/^[A-Za-z0-9+/]*$/.test(standard)) return null;
	try {
		const binary = atob(standard.padEnd(Math.ceil(standard.length / 4) * 4, "="));
		return Uint8Array.from(binary, (char) => char.charCodeAt(0));
	} catch {
		return null;
	}
}
