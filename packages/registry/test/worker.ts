import type {
	MemoryAgentEvent,
	ModelKeyCapPassed,
	ReleasePilotScope,
	ReviewPullState,
	SandboxBudgetPassed,
	SandboxMinutesPassed,
	SandboxRepository,
	TriggerTurnOutcome,
} from "@gateweave/agents-model";
import { AGENTS_STAGING, RegistryDO as Registry } from "../src";
import type { DevinDispatcherLane } from "../src/devin-dispatcher";
import type { DevinWatchdogBinding } from "../src/devin-watchdog";
import { type ClaimBinding, type DispatchClaim, DispatchClaimStore } from "../src/dispatch-claim";
import type { ReleaseLinkEnv } from "../src/release-links";

export { SandboxMeterDO } from "../src";

/** A scheduled run the registry began, as the tests read it back. */
export interface StartedTurn {
	conversationId: string;
	text: string;
}

const STARTED_KEY = "test:started-turns";
const BUDGET_KEY = "test:budget-passed";
const MINUTES_KEY = "test:minutes-passed";
const MODEL_KEY_CAP_KEY = "test:model-key-cap-passed";
const FAIL_BUDGET_KEY = "test:fail-budget-alerts";
const FAIL_MINUTES_KEY = "test:fail-minutes-alerts";
const FAILED_BUDGET_KEY = "test:failed-budget-alerts";
const FAILED_MINUTES_KEY = "test:failed-minutes-alerts";
const FAIL_MODEL_KEY_CAP_KEY = "test:fail-model-key-cap-alerts";
const FAILED_MODEL_KEY_CAP_KEY = "test:failed-model-key-cap-alerts";
const USAGE_KEY = "test:usage";
const DESTROYED_KEY = "test:destroyed";
const REFUSED_KEY = "test:refused";
const BATCHES_KEY = "test:batches";
const MEMORY_KEY = "test:memory-events";
const HELD_KEY = "test:alarms-held";
const REVIEWS_KEY = "test:started-reviews";
const PULLS_KEY = "test:live-pulls";
const MESSAGE_KEY = "test:review-message";
const PULLS_READ_KEY = "test:live-pulls-read";
const DEVIN_DISPATCH_EVIDENCE = "test:devin-dispatch-evidence:";
const DEVIN_DISPATCH_TEST_FRESHNESS_MS = 30_000;

/**
 * The registry, beginning scheduled runs as the app's does, but with no runtime: the run begins in
 * the registry alone (`beginTriggerTurn`), and the tests read what was begun, and what the app
 * would have emailed about the sandbox budget.
 */
export class RegistryDO extends Registry {
	#testReleaseScope: ReleasePilotScope | null | undefined;
	#holdTriggerStart = false;
	#triggerStartEntered = false;
	#releaseTriggerStart: (() => void) | undefined;

	setTestReleaseScope(scope: ReleasePilotScope | null): void {
		this.#testReleaseScope = scope;
	}

	protected override currentReleaseScope(): ReleasePilotScope | null {
		return this.#testReleaseScope === undefined
			? super.currentReleaseScope()
			: this.#testReleaseScope;
	}

	holdTriggerStart(): void {
		this.#holdTriggerStart = true;
		this.#triggerStartEntered = false;
	}

	triggerStartEntered(): boolean {
		return this.#triggerStartEntered;
	}

	releaseTriggerStart(): void {
		this.#holdTriggerStart = false;
		this.#releaseTriggerStart?.();
		this.#releaseTriggerStart = undefined;
	}

	protected override async beforeTriggerStart(): Promise<void> {
		if (!this.#holdTriggerStart) return;
		this.#triggerStartEntered = true;
		await new Promise<void>((resolve) => {
			this.#releaseTriggerStart = resolve;
		});
	}

	protected override async startTriggerTurn(
		conversationId: string,
		text: string,
		attemptId: string,
	): Promise<TriggerTurnOutcome> {
		const started = this.ctx.storage.kv.get<StartedTurn[]>(STARTED_KEY) ?? [];
		this.ctx.storage.kv.put(STARTED_KEY, [...started, { conversationId, text }]);
		const turn = await this.beginTriggerTurn(conversationId, text, attemptId);
		return "status" in turn ? { runId: null, error: turn.message } : { runId: turn.runId };
	}

	protected override async startReviewTurn(
		conversationId: string,
		attemptId: string,
	): Promise<TriggerTurnOutcome> {
		const started = this.ctx.storage.kv.get<string[]>(REVIEWS_KEY) ?? [];
		this.ctx.storage.kv.put(REVIEWS_KEY, [...started, conversationId]);
		const message = this.ctx.storage.kv.get<string>(MESSAGE_KEY) ?? "The review's message";
		const turn = await this.beginReviewTurn(conversationId, message, attemptId);
		return "status" in turn ? { runId: null, error: turn.message } : { runId: turn.runId };
	}

	/**
	 * The pull requests as GitHub has them, which a test sets with `livePull`. One it has not set is
	 * open at the head the review is of, as the registry finds most of them; one set to null cannot
	 * be read, as when GitHub does not answer.
	 */
	protected override async readReviewPull(
		_repository: SandboxRepository,
		number: number,
		head: string,
	): Promise<ReviewPullState | "gone" | null> {
		const read = this.ctx.storage.kv.get<number[]>(PULLS_READ_KEY) ?? [];
		this.ctx.storage.kv.put(PULLS_READ_KEY, [...read, number]);
		const pulls =
			this.ctx.storage.kv.get<Record<string, ReviewPullState | "gone" | null>>(PULLS_KEY) ?? {};
		const set = pulls[String(number)];
		return set === undefined ? { state: "open", head, draft: false } : set;
	}

	/** Sets what GitHub says of a pull request, for the reviews the alarm admits next. */
	livePull(number: number, state: ReviewPullState | "gone" | null): void {
		const pulls =
			this.ctx.storage.kv.get<Record<string, ReviewPullState | "gone" | null>>(PULLS_KEY) ?? {};
		pulls[String(number)] = state;
		this.ctx.storage.kv.put(PULLS_KEY, pulls);
	}

	/** The message the registry begins the next reviews with, in place of a short one. */
	reviewMessageIs(text: string): void {
		this.ctx.storage.kv.put(MESSAGE_KEY, text);
	}

	/** The pull requests the registry read from GitHub before admitting their reviews. */
	pullsRead(): number[] {
		return this.ctx.storage.kv.get<number[]>(PULLS_READ_KEY) ?? [];
	}

	/** The conversations the registry began reviews in. */
	startedReviews(): string[] {
		return this.ctx.storage.kv.get<string[]>(REVIEWS_KEY) ?? [];
	}

	protected override async destroyConversation(conversationId: string): Promise<void> {
		if (this.ctx.storage.kv.get<string[]>(REFUSED_KEY)?.includes(conversationId)) {
			throw new Error("That conversation cannot be reached");
		}
		const destroyed = this.ctx.storage.kv.get<string[]>(DESTROYED_KEY) ?? [];
		this.ctx.storage.kv.put(DESTROYED_KEY, [...destroyed, conversationId]);
	}

	override async alarm(): Promise<void> {
		// A test that holds alarms runs them itself (`alarmNow`), so one never fires between its steps.
		if (this.ctx.storage.kv.get(HELD_KEY)) return;
		// Adding even an empty batch to a frozen registry changes the keys a move has counted.
		const batches = this.ctx.storage.kv.get<number[]>(BATCHES_KEY);
		if (!batches) return super.alarm();
		const before = this.destroyedConversations().length;
		await super.alarm();
		this.ctx.storage.kv.put(BATCHES_KEY, [
			...batches,
			this.destroyedConversations().length - before,
		]);
	}

	/** Record batch sizes only for the test that measures them. */
	recordDestructionBatches(): void {
		this.ctx.storage.kv.put(BATCHES_KEY, []);
	}

	/** Has the alarms that fire on their own do nothing, until the test runs one with `alarmNow`. */
	holdAlarms(): void {
		this.ctx.storage.kv.put(HELD_KEY, true);
	}

	/** Runs the alarm's work now, though alarms are held. */
	async alarmNow(): Promise<void> {
		const held = this.ctx.storage.kv.get(HELD_KEY);
		this.ctx.storage.kv.delete(HELD_KEY);
		try {
			await this.alarm();
		} finally {
			if (held) this.ctx.storage.kv.put(HELD_KEY, true);
		}
	}

	/** How many conversations each alarm destroyed. */
	destroyedPerAlarm(): number[] {
		return this.ctx.storage.kv.get<number[]>(BATCHES_KEY) ?? [];
	}

	/** The conversations the app would have destroyed. */
	destroyedConversations(): string[] {
		return this.ctx.storage.kv.get<string[]>(DESTROYED_KEY) ?? [];
	}

	/** Has these fail to be destroyed, as an object that cannot be reached does. */
	refuseToDestroy(conversationIds: string[]): void {
		this.ctx.storage.kv.put(REFUSED_KEY, conversationIds);
	}

	startedTurns(): StartedTurn[] {
		return this.ctx.storage.kv.get<StartedTurn[]>(STARTED_KEY) ?? [];
	}

	protected override async sandboxBudgetPassed(passed: SandboxBudgetPassed): Promise<void> {
		if (this.#failsNext(FAIL_BUDGET_KEY, FAILED_BUDGET_KEY)) {
			throw new Error("The test's budget alert failed");
		}
		const heard = this.ctx.storage.kv.get<SandboxBudgetPassed[]>(BUDGET_KEY) ?? [];
		this.ctx.storage.kv.put(BUDGET_KEY, [...heard, passed]);
	}

	protected override async sandboxMinutesPassed(passed: SandboxMinutesPassed): Promise<void> {
		if (this.#failsNext(FAIL_MINUTES_KEY, FAILED_MINUTES_KEY)) {
			throw new Error("The test's minutes alert failed");
		}
		this.ctx.storage.kv.put(MINUTES_KEY, [...this.minutesPassed(), passed]);
	}

	protected override async modelKeyCapPassed(passed: ModelKeyCapPassed): Promise<void> {
		if (this.#failsNext(FAIL_MODEL_KEY_CAP_KEY, FAILED_MODEL_KEY_CAP_KEY)) {
			throw new Error("The test's model-key cap alert failed");
		}
		this.ctx.storage.kv.put(MODEL_KEY_CAP_KEY, [...this.modelKeyCapsPassed(), passed]);
	}

	/** What a run reserved as it began, for the reservation tests. */
	reservationOf(runId: string): { costMicros: number | null; seconds: number | null } | null {
		const row = this.ctx.storage.sql
			.exec("SELECT reserved_cost, reserved_seconds FROM runs WHERE id = ?", runId)
			.one() as { reserved_cost: number | null; reserved_seconds: number | null } | undefined;
		if (!row) return null;
		return { costMicros: row.reserved_cost, seconds: row.reserved_seconds };
	}

	/** The sandbox settlements still waiting for the shared meter. */
	pendingSandboxSettlements(): number {
		return [...this.ctx.storage.kv.list({ prefix: "sandbox-settlement:" })].length;
	}

	/** When maintenance will run again even if no new turn arrives. */
	maintenanceAlarmAt(): Promise<number | null> {
		return this.ctx.storage.getAlarm();
	}

	/** How a run's reservation settled, for the expiry tests. */
	runAccountingOf(
		runId: string,
	): { status: string; cost: number | null; endedAt: number | null } | null {
		const row = this.ctx.storage.sql
			.exec("SELECT status, cost, ended_at FROM runs WHERE id = ?", runId)
			.one() as { status: string; cost: number | null; ended_at: number | null } | undefined;
		if (!row) return null;
		return { status: row.status, cost: row.cost, endedAt: row.ended_at };
	}

	/** What owners and admins would have been emailed about model-key spending caps. */
	modelKeyCapsPassed(): ModelKeyCapPassed[] {
		return this.ctx.storage.kv.get<ModelKeyCapPassed[]>(MODEL_KEY_CAP_KEY) ?? [];
	}

	#failsNext(failuresKey: string, failedKey: string): boolean {
		const failures = this.ctx.storage.kv.get<number>(failuresKey) ?? 0;
		if (failures === 0) return false;
		this.ctx.storage.kv.put(failuresKey, failures - 1);
		this.ctx.storage.kv.put(failedKey, (this.ctx.storage.kv.get<number>(failedKey) ?? 0) + 1);
		return true;
	}

	failBudgetAlerts(count: number): void {
		this.ctx.storage.kv.put(FAIL_BUDGET_KEY, count);
	}

	failMinutesAlerts(count: number): void {
		this.ctx.storage.kv.put(FAIL_MINUTES_KEY, count);
	}

	failedBudgetAlerts(): number {
		return this.ctx.storage.kv.get<number>(FAILED_BUDGET_KEY) ?? 0;
	}

	failedMinutesAlerts(): number {
		return this.ctx.storage.kv.get<number>(FAILED_MINUTES_KEY) ?? 0;
	}

	failModelKeyCapAlerts(count: number): void {
		this.ctx.storage.kv.put(FAIL_MODEL_KEY_CAP_KEY, count);
	}

	failedModelKeyCapAlerts(): number {
		return this.ctx.storage.kv.get<number>(FAILED_MODEL_KEY_CAP_KEY) ?? 0;
	}

	protected override recordUsage(point: AnalyticsEngineDataPoint): void {
		const written = this.ctx.storage.kv.get<AnalyticsEngineDataPoint[]>(USAGE_KEY) ?? [];
		this.ctx.storage.kv.put(USAGE_KEY, [...written, point]);
		super.recordUsage(point);
	}

	protected override async readDevinDispatcherTrackEvidence(
		lane: DevinDispatcherLane,
		binding: DevinWatchdogBinding,
	): Promise<unknown> {
		// Hook composition tests opt into the production read: everything — config
		// validation, the exact wire, the credential discipline — runs for real, with only
		// the network itself synthetically stubbed.
		if (this.ctx.storage.kv.get(`${DEVIN_DISPATCH_EVIDENCE}realHook`)) {
			return super.readDevinDispatcherTrackEvidence(lane, binding);
		}
		const delay = this.ctx.storage.kv.get<number>(
			`${DEVIN_DISPATCH_EVIDENCE}delay:${binding.bindingId}`,
		);
		if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
		return (
			this.ctx.storage.kv.get<{ track: unknown; provider: unknown }>(
				`${DEVIN_DISPATCH_EVIDENCE}${binding.bindingId}`,
			)?.track ?? null
		);
	}

	/** Test-only opt-in to the production Track hook instead of the injected fixture. */
	useRealTrackHook(): void {
		this.ctx.storage.kv.put(`${DEVIN_DISPATCH_EVIDENCE}realHook`, true);
	}

	protected override async readDevinDispatcherTrackPositive(
		lane: DevinDispatcherLane,
		binding: DevinWatchdogBinding,
	): Promise<{
		evidence: unknown;
		reReadPins?: {
			readonly trackWorkspaceId: string;
			readonly taskKey: string;
			readonly registrationGeneration: string;
			readonly approvalId: string;
			readonly approvalExpiresAt: number;
			readonly taskRevision: number;
			readonly evidenceAt: number;
		};
	} | null> {
		if (this.ctx.storage.kv.get(`${DEVIN_DISPATCH_EVIDENCE}realHook`)) {
			return super.readDevinDispatcherTrackPositive(lane, binding);
		}
		const track = this.ctx.storage.kv.get<{ track: unknown; provider: unknown }>(
			`${DEVIN_DISPATCH_EVIDENCE}${binding.bindingId}`,
		)?.track as
			| {
					taskKey?: string;
					taskRevision?: number;
					evidenceAt?: number;
					approvalExpiresAt?: number;
			  }
			| null
			| undefined;
		const delay = this.ctx.storage.kv.get<number>(
			`${DEVIN_DISPATCH_EVIDENCE}delay:${binding.bindingId}`,
		);
		if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
		if (!track) return null;
		// The test double speaks the same typed hook shape as the strict client: pins are
		// synthesized deterministically from the injected evidence, so a content-unchanged
		// re-read compares equal exactly as a real re-read of an unchanged task would.
		return {
			evidence: track,
			reReadPins: {
				trackWorkspaceId: "tw_test_double",
				taskKey: track.taskKey ?? "unknown",
				registrationGeneration: `gen/${binding.bindingId}`,
				approvalId: `apv/${binding.bindingId}`,
				approvalExpiresAt: track.approvalExpiresAt ?? 0,
				taskRevision: track.taskRevision ?? 0,
				evidenceAt: track.evidenceAt ?? 0,
			},
		};
	}

	/** Test-only evidence-read delay, for the stale-READY fixture. */
	setDevinDispatcherEvidenceDelay(bindingId: string, ms: number): void {
		this.ctx.storage.kv.put(`${DEVIN_DISPATCH_EVIDENCE}delay:${bindingId}`, ms);
	}

	protected override async readDevinDispatcherProviderEvidence(
		_lane: DevinDispatcherLane,
		binding: DevinWatchdogBinding,
	): Promise<unknown> {
		const countKey = `${DEVIN_DISPATCH_EVIDENCE}providerReads:${binding.bindingId}`;
		const reads = (this.ctx.storage.kv.get<number>(countKey) ?? 0) + 1;
		this.ctx.storage.kv.put(countKey, reads);
		if (this.ctx.storage.kv.get(`${DEVIN_DISPATCH_EVIDENCE}providerThrow:${binding.bindingId}`)) {
			// The first read per binding is the pre-pass and answers normally; the fault is
			// for the FINAL read only, so the tick's ingest baseline is undisturbed.
			if (reads >= 2) throw new Error("synthetic provider read rejection");
		}
		const stored =
			this.ctx.storage.kv.get<{ track: unknown; provider: unknown }>(
				`${DEVIN_DISPATCH_EVIDENCE}${binding.bindingId}`,
			)?.provider ?? null;
		const regressBy = this.ctx.storage.kv.get<number>(
			`${DEVIN_DISPATCH_EVIDENCE}providerRegress:${binding.bindingId}`,
		);
		if (regressBy && reads >= 2 && stored && typeof stored === "object") {
			// The final read's stamp steps backwards while every other field carries on
			// verbatim — the minimal regression the survivor gate exists to catch.
			const evidence = stored as { providerEvidenceAt?: number };
			return { ...evidence, providerEvidenceAt: (evidence.providerEvidenceAt ?? 0) - regressBy };
		}
		return stored;
	}

	/** Test-only: the final provider read of one binding answers with its stamp regressed. */
	async setDevinDispatcherProviderRegress(bindingId: string, ms: number): Promise<void> {
		this.ctx.storage.kv.put(`${DEVIN_DISPATCH_EVIDENCE}providerRegress:${bindingId}`, ms);
	}

	/** Test-only: make the provider evidence read of one binding reject. */
	async setDevinDispatcherProviderThrow(bindingId: string): Promise<void> {
		this.ctx.storage.kv.put(`${DEVIN_DISPATCH_EVIDENCE}providerThrow:${bindingId}`, 1);
	}

	/** Synthetic per-binding admission and billing evidence; nothing here reaches Track or Devin. */
	setDevinDispatcherEvidence(bindingId: string, track: unknown, provider: unknown): void {
		this.ctx.storage.kv.put(`${DEVIN_DISPATCH_EVIDENCE}${bindingId}`, { track, provider });
	}

	/** Test-only server setting override, isolated by this Durable Object's copied env. */
	async setDevinDispatcherSettings(settings: Record<string, string | null>): Promise<void> {
		const mutable = this.env as unknown as Record<string, string | undefined>;
		for (const [key, value] of Object.entries(settings)) {
			if (value === null) delete mutable[key];
			else mutable[key] = value;
		}
		await this.ctx.storage.setAlarm(Date.now());
	}

	writeDevinDispatcherOperator(
		workspaceId: string,
		lane: string,
		generation: number,
		armed: boolean,
		paused: boolean,
	): { written: true } | { written: false; reason: string } {
		return new DispatchClaimStore(
			this.ctx.storage,
			DEVIN_DISPATCH_TEST_FRESHNESS_MS,
		).writeOperatorReceipt(workspaceId, lane, { generation, armed, paused }, Date.now());
	}

	readDevinDispatcherClaim(binding: ClaimBinding): DispatchClaim | null {
		return (
			new DispatchClaimStore(this.ctx.storage, DEVIN_DISPATCH_TEST_FRESHNESS_MS).read(binding) ??
			null
		);
	}

	protected override async memoryChanged(event: MemoryAgentEvent): Promise<void> {
		const heard = this.ctx.storage.kv.get<MemoryAgentEvent[]>(MEMORY_KEY) ?? [];
		this.ctx.storage.kv.put(MEMORY_KEY, [...heard, event]);
	}

	/** What agents remembered and forgot, as the app's audit log would hear it. */
	memoryEvents(): MemoryAgentEvent[] {
		return this.ctx.storage.kv.get<MemoryAgentEvent[]>(MEMORY_KEY) ?? [];
	}

	/** The usage events this registry wrote, as the deployment's dataset would get them. */
	usageWritten(): AnalyticsEngineDataPoint[] {
		return this.ctx.storage.kv.get<AnalyticsEngineDataPoint[]>(USAGE_KEY) ?? [];
	}

	/** The shares of the sandbox budget this registry told of, as the app emails them. */
	budgetPassed(): SandboxBudgetPassed[] {
		return this.ctx.storage.kv.get<SandboxBudgetPassed[]>(BUDGET_KEY) ?? [];
	}

	/** The shares of monthly sandbox minutes this registry told the workspace's owners about. */
	minutesPassed(): SandboxMinutesPassed[] {
		return this.ctx.storage.kv.get<SandboxMinutesPassed[]>(MINUTES_KEY) ?? [];
	}
}

/** Registry fixture with staging's verified URL and an isolated set of runtime settings. */
export class RegistryStaging extends RegistryDO {
	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, { ...env, BETTER_AUTH_URL: AGENTS_STAGING } as unknown as Cloudflare.Env);
	}

	setTestScriptedRelease(scope: ReleasePilotScope | null): void {
		this.setTestReleaseScope(scope);
		const settings = this.env as ReleaseLinkEnv;
		if (scope) settings.AGENTS_RELEASE_PILOT_SCRIPTED = JSON.stringify(scope);
		else delete settings.AGENTS_RELEASE_PILOT_SCRIPTED;
	}
}

/** The registry on a server whose operator set no `SECRETS_KEY`, or took it away. */
export class RegistryWithoutKey extends RegistryDO {
	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		// The generated type gives the test Worker's own SECRETS_KEY as the only value it can have.
		super(ctx, { ...env, SECRETS_KEY: undefined } as unknown as Cloudflare.Env);
	}
}

export default {
	fetch: () => new Response(null, { status: 404 }),
} satisfies ExportedHandler;
