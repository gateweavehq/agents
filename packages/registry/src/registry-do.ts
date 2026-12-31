import { DurableObject } from "cloudflare:workers";
import { GitHubError, pullRequest, sharedApp } from "@gateweave/agents-github";
import {
	type Agent,
	type AgentDefinitionInput,
	type AgentDefinitionUpdate,
	type AgentDetail,
	type AgentPinInput,
	type AgentSnapshot,
	type ApplyOutcome,
	type ApplyRefusal,
	type AssetDetail,
	type AssetVersion,
	type CheckContinuationSettings,
	type Conversation,
	canonicalGitHubId,
	checkContinuationSettings,
	conversationBranch,
	type EnvRefusal,
	type EnvSecret,
	type EnvSecretInput,
	type EnvSetEditInput,
	type EnvSetEntry,
	type EnvSetInput,
	type EvaluationSetupManifest,
	FILES_NOT_OFFERED,
	type FilesSettings,
	filesOffered,
	type GitLabConnection,
	type GitLabConnectionInput,
	registryRowId as id,
	installationRepositories,
	isKeyedProvider,
	type LibraryEditInput,
	type LibraryEntry,
	type LibraryTarget,
	type MailIngressPin,
	type McpCheck,
	type McpCheckResult,
	type McpServerEditInput,
	type McpServerEntry,
	type McpServerInput,
	type McpToolObservationInput,
	type McpToolPinEvent,
	type McpToolPolicy,
	type Memory,
	type MemoryAgentEvent,
	type MemoryEditInput,
	type MemoryFilter,
	type MemoryInput,
	type MemoryPage,
	type MemoryRefusal,
	type ModelKeyCapPassed,
	type ModelKeyCaps,
	type ModelKeyCapsInput,
	type NewTeamInput,
	type Overview,
	type Project,
	type ProjectDetail,
	type ProjectInput,
	type ProjectPatch,
	type ProviderKey,
	type ProviderKeyInput,
	type ProviderModel,
	type ProviderRefusal,
	type PullRequestReview,
	RELEASE_SCRIPT_MODEL,
	RELEASE_SCRIPT_PROVIDER,
	REVIEW_MESSAGE_LIMIT,
	type RecallInput,
	type RecallOutcome,
	type ReleasePilotScope,
	type RememberInput,
	type RememberOutcome,
	type Repository,
	type RepositoryChecksInput,
	type RepositoryDetail,
	type RepositoryInput,
	type ReviewCounts,
	type ReviewDelivery,
	type ReviewPullState,
	type ReviewSetupPlan,
	type Run,
	type RunCursor,
	type RunFinish,
	type RunnableAgent,
	type RunPullRequestInput,
	type RunUsage,
	releasePilotScope,
	repositoryInputs,
	reviewContinuationReviewers,
	reviewTimestamp,
	runFinish,
	runPullRequest,
	SANDBOX_BUDGET_ALERTS,
	SANDBOX_BUDGET_SPENT,
	SANDBOX_NOT_INVITED,
	SANDBOX_NOT_OFFERED,
	type SandboxBudgetPassed,
	type SandboxMinutesPassed,
	type SandboxRepository,
	type SandboxSettings,
	type ScanResult,
	type Setup,
	type SetupDetail,
	type SetupEntry,
	type SetupImportInput,
	type SetupInput,
	type SetupPins,
	sandboxIdleMinutes,
	sandboxLimits,
	sandboxOfferTo,
	scanResult,
	type Team,
	type TeamDetail,
	type TeamEntry,
	type TeamGraphInput,
	type TeamInput,
	type TelemetryExportResult,
	type TelemetryInput,
	type TelemetrySettings,
	type TelemetryTarget,
	type ToolCall,
	type ToolCallFilter,
	type ToolCallReport,
	type ToolLimitRequest,
	type ToolLimitVerdict,
	type ToolRule,
	type ToolRuleEvent,
	type TotaledRun,
	type TrackPendingChoices,
	type TrackPendingInput,
	type TrackSourceLocator,
	type TrackSourceSave,
	type TrackTriagePlan,
	type TrackWorkPlan,
	type Trigger,
	type TriggerEntry,
	type TriggerHeaders,
	type TriggerInput,
	type TriggerPatch,
	type TriggerReceipt,
	type TriggerRefusal,
	type TriggerTarget,
	type TriggerTurnOutcome,
	type TurnMcpServer,
	type TurnVia,
	triggerMessage,
	turnVia,
	type WikiDetail,
	type WikiEntry,
	type WikiPage,
	type WikiStartInput,
	type WouldRefuseCounts,
	type WrittenAssetInput,
	wouldRefuseCounts,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import * as v from "valibot";
import migrations from "../drizzle/migrations";
import { recordPullRequest } from "./apply";
import type { BackupRow } from "./backup";
import { type BudgetSettings, RegistryBudget } from "./budget";
import {
	type CheckReceipt,
	type CheckReceiptReason,
	checkOptIn,
	checkReceipt,
	checkTurnsOf,
	listCheckReceipts,
	nextCheckReceiptAt,
	nextCheckSweepAt,
	settleCheckReceipt,
	startCheckReceipt,
	sweepCheckReceipts,
} from "./check-continuations";
import type { ChecksSet } from "./checks";
import type { CodeAccess, CodeReader, CodeReading } from "./code-readers";
import {
	type ConversationTurn,
	conversationParties,
	noteTurn,
	startNestedConversation,
} from "./conversations";
import * as schema from "./db/schema";
import { agentRepository, agentSnapshot, type MovedPin } from "./definitions";
import {
	type DevinDispatcherEnv,
	type DevinDispatcherLane,
	devinDispatcherConfigFor,
	ingestDevinTrackEvidence,
	parseDevinProviderEvidenceEligibility,
	runDevinDispatch,
} from "./devin-dispatcher";
import { type DevinTrackHookEnv, readDevinTrackHookPositive } from "./devin-track-hook";
import {
	claimDueDevinWatchdogs,
	type DevinWatchdogBinding,
	type DevinWatchdogEnv,
	type DevinWatchdogObservation,
	type DevinWatchdogScanState,
	devinWatchdogActiveConfigFor,
	devinWatchdogConfigFor,
	devinWatchdogScanState,
	nextDevinWatchdogAt,
	observeDevinWorker,
	type PendingDevinWatchdog,
	readDevinSessionDetails,
	readDevinSessionMessagesPage,
	readDevinWatchdogLanes,
	reconcileDevinWatchdogBindings,
	settleDevinWatchdog,
} from "./devin-watchdog";
import { DispatchClaimStore } from "./dispatch-claim";
import { closeUnsentSecrets } from "./environment";
import {
	evaluationCandidate,
	getEvaluationSetup,
	type RunEvaluationSetup,
	sealEvaluationSetup,
} from "./evaluation-setup";
import {
	dueConversations,
	nextDestroyAt,
	noteDestroyed,
	noteDestroyFailed,
	queueConversationsOf,
	queuedConversations,
} from "./forget";
import {
	applicationState,
	evidencePullNumber,
	flag,
	optionalVersion,
	positiveWhole,
	repositoryProvider,
	requestId,
	reviewedCommit,
	textAtMost,
} from "./inline-checks";
import { configuredJurisdiction, objectsIn } from "./jurisdiction";
import { mailDraftScope, projectMailIngress } from "./mail-ingress";
import { agentServers, BIND_UNSENT_SECRETS, bindUnsentSecrets, turnServers } from "./mcp-servers";
import type { McpToolObservationOutcome } from "./mcp-tool-pins";
import { forgetMemoriesOf } from "./memory";
import {
	beginImport,
	checkCopy,
	digestForMove,
	endImport,
	forgetSealed,
	forgetState,
	forgottenMove,
	freezeEnds,
	freezeForMove,
	MOVING_MESSAGE,
	type MoveCursor,
	type MoveForgetResult,
	type MoveKeys,
	type MoveManifest,
	type MovePage,
	type MoveRows,
	mayImport,
	movedFrom,
	moveStateAtStart,
	moveStateNow,
	type RegistryMoveOut,
	readForMove,
	readKeysForMove,
	sealForMove,
	type Thawed,
	thaw,
	thawAfterMove,
	writeForMove,
	writeKeysForMove,
} from "./move";
import {
	admitOutsideTask,
	type OutsideAdmission,
	outsideTaskOf,
	settleOutsideTask,
} from "./outside-tasks";
import { runPassOnce } from "./passes";
import { modelKeyCap, modelKeyCapMicros, modelKeyCapsOf } from "./providers";
import type { PullRequestReviewSetupMade } from "./pull-request-review-setup";
import {
	admitReview,
	dueReview,
	dueReviews,
	expireReviews,
	failReview,
	finishReviewRun,
	holdToPull,
	nextReviewAt,
	queueReviews,
	REVIEWS_PER_ALARM,
	retryReview,
	reviewOfConversation,
	reviewRepository,
	startReview,
} from "./pull-request-reviews";
import {
	agentPause,
	getAsset,
	getAssetVersion,
	getRepository,
	listRepositories,
	PAUSED_AGENT,
	readOverview,
} from "./queries";
import { dueScans, finishScan, nextScanAt, retryScan } from "./queue";
import { RegistryAgents } from "./registry-agents";
import { RegistryBackup } from "./registry-backup";
import {
	type CheckSuiteDelivery,
	RegistryCheckContinuations,
} from "./registry-check-continuations";
import { RegistryChecks } from "./registry-checks";
import { RegistryCodeReaders } from "./registry-code-readers";
import { RegistryConversations } from "./registry-conversations";
import {
	type EvidenceRetention,
	evidenceRetention,
	outsideTask,
	type PullRequestLifecycle,
	type PullRequestObservation,
	type PullRequestReconciliation,
	pullRequestLifecycle,
	pullRequestObservation,
	pullRequestReconciliation,
	triggerDelivery,
} from "./registry-do-checks";
import { RegistryEnvironment } from "./registry-environment";
import { RegistryEvaluations } from "./registry-evaluations";
import { evidenceKey, RegistryEvidenceStatus } from "./registry-evidence-status";
import { RegistryGitLab } from "./registry-gitlab";
import { externalRepositoryId, registryKey } from "./registry-keys";
import { RegistryLibrary } from "./registry-library";
import {
	type McpOAuthOpened,
	type McpOAuthParts,
	RegistryMcpServers,
} from "./registry-mcp-servers";
import { RegistryMcpTools } from "./registry-mcp-tools";
import { RegistryMemory } from "./registry-memory";
import { RegistryProjects } from "./registry-projects";
import { RegistryProviderKeys } from "./registry-provider-keys";
import { RegistryPullRequestReviews } from "./registry-pull-request-reviews";
import { RegistryRunInspection } from "./registry-run-inspection";
import { RegistryScans } from "./registry-scans";
import { RegistrySetupApplications } from "./registry-setup-applications";
import { RegistrySetups } from "./registry-setups";
import { RegistryTeams } from "./registry-teams";
import { RegistryTelemetry } from "./registry-telemetry";
import { RegistryTrackSources } from "./registry-track-sources";
import { type ConnectedTrigger, RegistryTriggerAdmin } from "./registry-trigger-admin";
import { RegistryWikis } from "./registry-wikis";
import {
	AGENTS_STAGING,
	claimReleaseLinks,
	mappedRelease,
	nextReleaseLinkAt,
	ownsReleaseLink,
	type PendingReleaseLink,
	queueReleaseLink,
	type ReleaseLinkEnv,
	readReleaseScope,
	releaseLinkOf,
	releaseLinkSecret,
	releaseLinkSettings,
	releaseStagingConfigured,
	sameReleaseScope,
	scriptedReleaseMode,
	sendReleaseLink,
	settleReleaseLink,
} from "./release-links";
import {
	REVIEW_CONTINUATION_CONSENT,
	type ReviewContinuationConsent,
	type ReviewContinuationObservation,
	type ReviewContinuationRepositoryBinding,
	reviewContinuationObservation,
	reviewContinuationRepositoryBinding,
	sameReviewContinuationBinding,
	storedReviewContinuationConsent,
} from "./review-continuation-consent";
import {
	type ReviewContinuationBinding,
	type ReviewContinuationInput,
	type ReviewContinuationRefusal,
	type ReviewContinuationSnapshot,
	readReviewContinuationEvidence,
	reviewContinuationSnapshot,
} from "./review-continuation-evidence";
import {
	type ReviewContinuationClaimResult,
	readReviewReceipt,
	recordReviewReceipt,
	writeReviewContinuationClaim,
} from "./review-continuations";
import {
	beginRun,
	expireRuns,
	finishRun,
	getRun,
	hasRuns,
	keyedProviderCost,
	latestRunStatus,
	nextRunExpiryAt,
	recordRunPullRequest,
	refuseRun,
	runHadSandbox,
	runningRuns,
} from "./runs";
import { importSample, type SampleInput } from "./sample";
import {
	METER_NAME,
	type MeterReading,
	type SandboxMeterDO,
	sandboxMonthResetsOn,
	type UtcMonth,
	utcDay,
	utcMonth,
} from "./sandbox-meter";
import { type RepositorySource, scanRepository } from "./scanner";
import {
	applyScan,
	reconcileInstallation,
	recordScanError,
	removeInstallation,
	type ScanOutcome,
	syncRepositories,
} from "./scans";
import { replaceSealed, type SealedCounts, sealedCounts } from "./sealed";
import {
	type Sealer,
	type SecretsEnv,
	type SecretsProblem,
	sealerFor,
	secretsProblem,
} from "./secrets";
import {
	GITHUB_NOT_SET_UP,
	githubSetUp,
	readPullState,
	type SourceEnv,
	sourceFor,
	writerFor,
} from "./sources";
import type { Db } from "./state";
import { nestedTurnPlan, teamTurnPlan } from "./team-turns";
import { type TeamPosition, turnEdges } from "./teams";
import {
	consumeToolLimits,
	createToolRule,
	deleteToolRule,
	editToolRule,
	listToolRuleStates,
	listToolRules,
	type ToolRuleInput,
	type ToolRuleState,
} from "./tool-rules";
import {
	nextTrackReportAt,
	type PendingTrackReport,
	queueTrackReport,
	retryTrackReport,
	settleTrackReport,
	takeDueTrackReports,
} from "./track-report-outbox";
import {
	reportDestination,
	type TrackReport,
	trackFinishReport,
	trackReportBody,
} from "./track-reports";
import { trackSourceKeyPlace } from "./track-sources";
import type { TrackTriageMade } from "./track-triage";
import type { TrackWorkMade } from "./track-work";
import {
	admitDelivery,
	admitMailDelivery,
	admitRelease,
	admitScheduledRun,
	currentMailReservation,
	deliveryOf,
	dueSchedules,
	matchesScriptedExecution,
	nextScheduleAt,
	onTurn,
	releaseEnrollment,
	releaseEvidence,
	releaseExecutionContext,
	releaseOrdinaryFence,
	releaseReservation,
	releaseTarget,
	settleDelivery,
	settleMailReservation,
	trackQueuedReport,
	trackRefusalReport,
	triggerPlace,
	triggerRow,
	verifyDelivery,
} from "./triggers";
import { refused, type TurnRefusal } from "./turn-refusals";
import { type UsageSettings, usagePoint, writeUsage } from "./usage";
import {
	type WikiEnv,
	type WikiPageContext,
	type WikiPageInput,
	type WikiPlanContext,
	type WikiPlanInput,
	type WikiUsage,
	wikisUnderway,
} from "./wiki";

function mergedEvidenceKey(repository: string, number: number): string {
	return `pull-request-evidence-merged:${repository}:${zodParse(evidencePullNumber, number)}`;
}

function pullRequestLifecycleKey(repository: string, number: number): string {
	return `pull-request-lifecycle:${repository}:${zodParse(evidencePullNumber, number)}`;
}

function lifecycleRank(state: PullRequestLifecycle["state"]): number {
	return state === "merged" ? 3 : state === "closed" ? 2 : 1;
}

/**
 * Orders two provider observations. Merged is final. Otherwise a strictly newer provider
 * observation wins. Equal provider timestamps have no provider ordering, so the serialized local
 * observation version decides; an older in-flight read cannot overwrite a fresher one. Legacy or
 * unversioned equal observations fail closed.
 */
function orderedLifecycle(
	current: PullRequestLifecycle | null,
	incoming: PullRequestLifecycle,
): PullRequestLifecycle {
	if (!current) return incoming;
	if (current.state === "merged") return current;
	if (incoming.state === "merged") return incoming;
	if (incoming.observedAt > current.observedAt) return incoming;
	if (incoming.observedAt < current.observedAt) return current;
	const incomingVersion = incoming.observationVersion ?? 0;
	const currentVersion = current.observationVersion ?? 0;
	if (incomingVersion !== currentVersion) {
		return incomingVersion > currentVersion ? incoming : current;
	}
	return lifecycleRank(incoming.state) > lifecycleRank(current.state) ? incoming : current;
}

const PULL_REQUEST_RECONCILIATION_PREFIX = "pull-request-lifecycle-reconcile:";
const PULL_REQUEST_RECONCILIATION_DUE_PREFIX = "pull-request-lifecycle-reconcile-due:";
const PULL_REQUEST_RECONCILIATIONS_PER_ALARM = 4;
const PULL_REQUEST_RECONCILIATION_INDEX_SCAN = 16;
const PULL_REQUEST_RECONCILIATION_ATTEMPTS = 5;
const PULL_REQUEST_OBSERVATION_GRACE_MS = 30_000;

function pullRequestReconciliationKey(
	installationId: string,
	externalId: string,
	number: number,
): string {
	return `${PULL_REQUEST_RECONCILIATION_PREFIX}${installationId}:${externalId}:${zodParse(evidencePullNumber, number)}`;
}

function pullRequestReconciliationDueKey(
	nextAt: number,
	installationId: string,
	externalId: string,
	number: number,
): string {
	return `${PULL_REQUEST_RECONCILIATION_DUE_PREFIX}${String(nextAt).padStart(16, "0")}:${installationId}:${externalId}:${zodParse(evidencePullNumber, number)}`;
}

function pullRequestReconciliationDueAt(key: string): number | null {
	if (!key.startsWith(PULL_REQUEST_RECONCILIATION_DUE_PREFIX)) return null;
	const at = Number(key.slice(PULL_REQUEST_RECONCILIATION_DUE_PREFIX.length).split(":", 1)[0]);
	return Number.isSafeInteger(at) && at > 0 ? at : null;
}

function pullRequestObservationVersionKey(repository: string, number: number): string {
	return `pull-request-observation-version:${repository}:${zodParse(evidencePullNumber, number)}`;
}

function pullRequestReconciliationDelay(attempts: number): number {
	return Math.min(30_000 * 4 ** attempts, 3_600_000);
}

const EVIDENCE_RETENTION_PREFIX = "pull-request-evidence-retention:";
const EVIDENCE_RETENTION_EXPIRY_PREFIX = "pull-request-evidence-retention-expiry:";
const UNMERGED_CLOSE_EVIDENCE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const EVIDENCE_RETENTIONS_PER_ALARM = 10;
const EVIDENCE_DELETIONS_PER_ALARM = 100;

function evidenceRetentionKey(repository: string, number: number): string {
	return `${EVIDENCE_RETENTION_PREFIX}${repository}:${zodParse(evidencePullNumber, number)}`;
}

function evidenceRetentionExpiryKey(repository: string, number: number, expiresAt: number): string {
	return `${EVIDENCE_RETENTION_EXPIRY_PREFIX}${String(expiresAt).padStart(16, "0")}:${repository}:${zodParse(evidencePullNumber, number)}`;
}

function evidenceKeyPrefix(repository: string, number: number): string {
	return `pull-request-evidence:${repository}:${zodParse(evidencePullNumber, number)}:`;
}

/** Every evidence key of one pull request. */
function* evidenceKeys(
	storage: DurableObjectStorage,
	repository: string,
	number: number,
): Generator<string> {
	for (const [key] of storage.kv.list({ prefix: evidenceKeyPrefix(repository, number) })) {
		yield key;
	}
}

/** Deletes at most `limit` evidence keys and reports whether more were waiting. */
function deleteEvidenceKeysUpTo(
	storage: DurableObjectStorage,
	repository: string,
	number: number,
	limit: number,
): { deleted: number; remaining: boolean } {
	let deleted = 0;
	let remaining = false;
	for (const [key] of storage.kv.list({
		prefix: evidenceKeyPrefix(repository, number),
		limit: limit + 1,
	})) {
		if (deleted === limit) {
			remaining = true;
			break;
		}
		storage.kv.delete(key);
		deleted += 1;
	}
	return { deleted, remaining };
}

function evidenceRetentionExpiryAt(key: string): number | null {
	if (!key.startsWith(EVIDENCE_RETENTION_EXPIRY_PREFIX)) return null;
	const at = Number(
		key.slice(
			EVIDENCE_RETENTION_EXPIRY_PREFIX.length,
			EVIDENCE_RETENTION_EXPIRY_PREFIX.length + 16,
		),
	);
	return Number.isSafeInteger(at) && at > 0 ? at : null;
}

/**
 * Scans per alarm. Each takes a few requests to GitHub; three stay well inside the 50
 * subrequests a Worker on the free plan may make in one invocation. The alarm runs again for the
 * rest.
 */
const SCANS_PER_ALARM = 3;

/** A deleted person's conversations destroyed per alarm. Each takes two requests. */
const DESTROYS_PER_ALARM = 10;
const TRACK_REPORTS_PER_ALARM = 4;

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

function admissionKey(runId: string): string {
	return `sandbox-admission:${runId}`;
}

function settlementKey(month: string, runId: string): string {
	return `sandbox-settlement:${month}:${runId}`;
}

/** Time an admitted turn has to reach its synchronous run write before reconciliation may clean up. */
const SANDBOX_ADMISSION_WRITE_GRACE_MS = 30_000;
const SANDBOX_SETTLEMENT_RETRY_MS = 60_000;
const DEVIN_DISPATCH_EVIDENCE_FRESHNESS_MS = 30_000;

/**
 * Evidence freshness window: 30 seconds by default. A deployment may only narrow it —
 * never widen it — so the override cannot weaken any gate; it exists so tests can
 * exercise aging deterministically.
 */
function devinDispatchEvidenceFreshnessMs(env: unknown): number {
	const setting = (env as { AGENTS_DEVIN_DISPATCH_FRESHNESS_MS?: string })
		.AGENTS_DEVIN_DISPATCH_FRESHNESS_MS;
	if (!setting) return DEVIN_DISPATCH_EVIDENCE_FRESHNESS_MS;
	const parsed = Number(setting);
	if (!Number.isFinite(parsed) || parsed < 1) return DEVIN_DISPATCH_EVIDENCE_FRESHNESS_MS;
	return Math.min(parsed, DEVIN_DISPATCH_EVIDENCE_FRESHNESS_MS);
}

/** How long a fresh read's clearance holds for the turn it asked for. */
const CHECK_CLEARED_MS = 2 * 60 * 1000;

/** A repository's connection and its opt-in to continue after failed checks. */
export type CheckContinuationRepository = ReviewContinuationRepositoryBinding & {
	optInRevision: string | null;
	settings: CheckContinuationSettings | null;
};

/**
 * One instance per workspace, named by the workspace id. Holds the registry: projects,
 * repositories, the agents and assets found in them, the library, and setups with the pull
 * requests that apply them.
 *
 * The app worker calls it only after checking the caller's membership in D1, so it trusts that
 * the caller may see and change this workspace. It still validates what it is given.
 */
export class RegistryDO extends DurableObject {
	readonly #db: Db;
	readonly #budget: RegistryBudget;
	readonly #memory: RegistryMemory;
	readonly #library: RegistryLibrary;
	readonly #checks: RegistryChecks;
	readonly #codeReaders: RegistryCodeReaders;
	readonly #conversations: RegistryConversations;
	readonly #environment: RegistryEnvironment;
	readonly #backup: RegistryBackup;
	readonly #gitlab: RegistryGitLab;
	readonly #telemetry: RegistryTelemetry;
	readonly #providerKeys: RegistryProviderKeys;
	readonly #pullRequestReviews: RegistryPullRequestReviews;
	readonly #checkContinuations: RegistryCheckContinuations;
	readonly #evaluations: RegistryEvaluations;
	readonly #runInspection: RegistryRunInspection;
	readonly #triggerAdmin: RegistryTriggerAdmin;
	readonly #scans: RegistryScans;
	readonly #mcpServers: RegistryMcpServers;
	readonly #mcpTools: RegistryMcpTools;
	readonly #evidenceStatus: RegistryEvidenceStatus;
	readonly #trackSources: RegistryTrackSources;
	readonly #agents: RegistryAgents;
	readonly #projects: RegistryProjects;
	readonly #setups: RegistrySetups;
	readonly #setupApplications: RegistrySetupApplications;
	readonly #teams: RegistryTeams;
	readonly #wikis: RegistryWikis;
	/** Sandbox admissions whose meter RPC is in flight in this object. */
	readonly #sandboxAdmissionsInFlight = new Map<
		string,
		Promise<{ admitted: boolean; month: string }>
	>();
	readonly #sandboxReleasesInFlight = new Map<string, Promise<void>>();
	/** Seals this workspace's secrets, made on first use. */
	#sealer: Promise<Sealer | { unavailable: string }> | undefined;
	readonly #evidencePublishing = new Map<string, Promise<void>>();
	/** A queued work key can be rewritten while its earlier POST is still in flight. */
	readonly #evidenceStatusPosts = new Map<string, Set<Promise<void>>>();
	readonly #evidenceDisconnecting = new Map<string, { token?: string; promise: Promise<void> }>();
	#evidenceLifetime(installationId: string, externalId?: string): string {
		const installation =
			this.ctx.storage.kv.get<string>(`check-evidence-installation:${installationId}`) ?? "";
		const repository = externalId
			? this.ctx.storage.kv.get<string>(`check-evidence-repository:${externalId}`)
			: undefined;
		return repository ? `${installation}:${repository}` : installation;
	}
	#advanceRepositoryEvidenceEpoch(externalId: string): void {
		this.ctx.storage.kv.put(`check-evidence-repository:${externalId}`, crypto.randomUUID());
	}
	/** Persist the intent before any GitHub I/O. */
	async enqueueEvidenceStatus(
		externalId: string,
		head: string,
		number?: number,
	): Promise<"accepted" | "skipped" | "moving"> {
		return this.#evidenceStatus.enqueueEvidenceStatus(externalId, head, number);
	}

	/** The webhook and runtime submit only a repository and exact SHA; evidence is read at send time. */
	async publishEvidenceStatus(
		externalId: string,
		head: string,
		number?: number,
	): Promise<"accepted" | "skipped" | "moving"> {
		return this.#evidenceStatus.publishEvidenceStatus(externalId, head, number);
	}

	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		this.#db = drizzle(ctx.storage, { schema });
		this.#evidenceStatus = new RegistryEvidenceStatus({
			storage: ctx.storage,
			db: this.#db,
			env: () => this.env as SourceEnv,
			moving: () => Boolean(moveStateNow(this.ctx.storage, Date.now())),
			workspaceIsDeleted: () => this.workspaceIsDeleted(),
			liveRepositoryOf: (externalId) => this.#liveRepositoryOf("github", externalId) ?? null,
			scheduleAlarm: () => this.#scheduleAlarm(),
			evidenceLifetimeOf: (installationId, externalId) =>
				this.#evidenceLifetime(installationId, externalId),
			disconnecting: this.#evidenceDisconnecting,
			publishing: this.#evidencePublishing,
			posts: this.#evidenceStatusPosts,
		});
		this.#trackSources = new RegistryTrackSources({
			db: this.#db,
			storage: ctx.storage,
			write: (fn) => this.#write(fn),
			sealerOf: () => this.#sealerOf(),
			randomToken,
		});
		this.#budget = new RegistryBudget({
			db: this.#db,
			env: () => this.env as BudgetSettings,
			workspaceName: ctx.id.name ?? "",
			standInTurns: () => this.standInTurns(),
		});
		this.#memory = new RegistryMemory({
			db: this.#db,
			write: (fn) => this.#write(fn),
			waitUntil: (promise) => ctx.waitUntil(promise),
			changed: (event) => this.memoryChanged(event),
		});
		this.#library = new RegistryLibrary({ db: this.#db, write: (fn) => this.#write(fn) });
		this.#checks = new RegistryChecks({ db: this.#db, write: (fn) => this.#write(fn) });
		this.#codeReaders = new RegistryCodeReaders({ db: this.#db, write: (fn) => this.#write(fn) });
		this.#conversations = new RegistryConversations({
			db: this.#db,
			write: (fn) => this.#write(fn),
		});
		this.#mcpServers = new RegistryMcpServers({
			db: this.#db,
			write: (fn) => this.#write(fn),
			sealerOf: () => this.#sealerOf(),
			open: (sealer, place, sealed) => this.#open(sealer, place, sealed),
			openEnvironment: (agentId) => this.#environment.openEnvironment(agentId),
			randomToken,
		});
		this.#environment = new RegistryEnvironment({
			db: this.#db,
			write: (fn) => this.#write(fn),
			sealerOf: () => this.#sealerOf(),
			open: (sealer, place, sealed) => this.#open(sealer, place, sealed),
			clearAllMcpHealth: () => this.#mcpServers.clearAllHealth(),
		});
		this.#backup = new RegistryBackup({ db: this.#db, storage: ctx.storage });
		this.#scans = new RegistryScans({
			db: this.#db,
			write: (fn) => this.#write(fn),
			scheduleAlarm: () => this.#scheduleAlarm(),
			liveRepositoryOf: (provider, externalId) => this.#liveRepositoryOf(provider, externalId),
		});
		this.#gitlab = new RegistryGitLab({
			db: this.#db,
			write: (fn) => this.#write(fn),
			sealerOf: () => this.#sealerOf(),
			open: (sealer, place, sealed) => this.#open(sealer, place, sealed),
			scheduleAlarm: () => this.#scheduleAlarm(),
			requestScanOf: (provider, externalId) => this.requestScanOf(provider, externalId),
		});
		this.#telemetry = new RegistryTelemetry({
			db: this.#db,
			write: (fn) => this.#write(fn),
			sealerOf: () => this.#sealerOf(),
			open: (sealer, place, sealed) => this.#open(sealer, place, sealed),
		});
		this.#providerKeys = new RegistryProviderKeys({
			db: this.#db,
			write: (fn) => this.#write(fn),
			sealerOf: () => this.#sealerOf(),
			open: (sealer, place, sealed) => this.#open(sealer, place, sealed),
		});
		this.#checkContinuations = new RegistryCheckContinuations({
			db: this.#db,
			env: () => this.env as SourceEnv,
			write: (fn) => this.#write(fn),
			registryId: this.ctx.id.toString(),
			active: () => !moveStateNow(this.ctx.storage, Date.now()) && !this.workspaceIsDeleted(),
			binding: (repositoryId) => this.#connectedGitHubRepository(repositoryId),
			startTurn: (turn) => this.startCheckTurn(turn),
		});
		this.#pullRequestReviews = new RegistryPullRequestReviews({
			db: this.#db,
			write: (fn) => this.#write(fn),
		});
		this.#evaluations = new RegistryEvaluations({
			db: this.#db,
			write: (fn) => this.#write(fn),
			moving: () => Boolean(moveStateNow(this.ctx.storage, Date.now())),
			forgotten: () => forgottenMove(this.ctx.storage),
			liveRepositoryOf: (externalId) => this.#liveRepositoryOf("github", externalId),
			connectedGitHubRepository: (repositoryId) => this.#connectedGitHubRepository(repositoryId),
		});
		this.#runInspection = new RegistryRunInspection({
			db: this.#db,
			write: (fn) => this.#write(fn),
			withExpiredRuns: (read) => this.#withExpiredRuns(read),
			idleMinutes: () => this.#idleMinutes(),
		});
		this.#triggerAdmin = new RegistryTriggerAdmin({
			db: this.#db,
			write: (fn) => this.#write(fn),
			sealerOf: () => this.#sealerOf(),
			scheduleAlarm: () => this.#scheduleAlarm(),
		});
		this.#mcpTools = new RegistryMcpTools({
			db: this.#db,
			write: (fn) => this.#write(fn),
			noteEvents: (events) => this.#noteMcpToolPinEvents(events),
			clearHealth: (assetId) => this.#mcpServers.clearHealth(assetId),
		});
		this.#agents = new RegistryAgents({
			db: this.#db,
			write: (fn) => this.#write(fn),
			clearMcpHealth: () => this.#mcpServers.clearAllHealth(),
		});
		this.#projects = new RegistryProjects({ db: this.#db, write: (fn) => this.#write(fn) });
		this.#setups = new RegistrySetups({ db: this.#db, write: (fn) => this.#write(fn) });
		this.#setupApplications = new RegistrySetupApplications({
			db: this.#db,
			write: (fn) => this.#write(fn),
			scheduleAlarm: () => this.#scheduleAlarm(),
			writerFor: (repository) => writerFor(this.env as SourceEnv, repository),
		});
		this.#teams = new RegistryTeams({ db: this.#db, write: (fn) => this.#write(fn) });
		this.#wikis = new RegistryWikis({
			db: this.#db,
			write: (fn) => this.#write(fn),
			env: () => this.env as WikiEnv,
			workspaceId: ctx.id.name ?? "",
			sourceOf: (repository) => this.#sourceOf(repository),
			openKey: (provider) => this.#providerKeys.openKey(provider),
		});
		void ctx.blockConcurrencyWhile(async () => {
			// A registry sealed by a move runs nothing. Its tables may be older than the code,
			// or gone once the daily run has forgotten it.
			const moving = moveStateAtStart(ctx.storage, Date.now());
			if (moving === "sealed") return;
			// A frozen registry migrates too, so that it reads as the code expects. A migration that
			// writes rows would fail until the freeze ends; none is deployed while a move runs.
			await migrate(this.#db, migrations);
			// A half-filled copy runs nothing either, until the move that fills it starts it, and a
			// frozen one waits for its move: its alarm is set for when the freeze lapses.
			if (moving === "importing" || moving === "frozen") return;
			// Once, after 0030 began tying secrets to an origin: those stored before it.
			// A pass that throws is recorded as failed and the wake goes on (see `passes.ts`). This
			// one's failure closes the values it would have tied, which go nowhere until they are
			// entered again, rather than to the first origin that asks.
			runPassOnce(
				this.#db,
				(fn) => this.#write(fn),
				BIND_UNSENT_SECRETS,
				() => bindUnsentSecrets(this.#db),
				Date.now(),
				() => closeUnsentSecrets(this.#db),
			);
			// A migration may queue scans, as 0008 does.
			await this.#scheduleAlarm();
		});
	}

	// Reads, for the pages.

	overview(): Overview {
		return readOverview(this.#db);
	}

	listProjects(): Project[] {
		return this.#projects.list();
	}

	getProject(projectId: string): ProjectDetail | null {
		return this.#projects.get(projectId);
	}

	listRepositories(): Repository[] {
		return listRepositories(this.#db);
	}

	getRepository(repositoryId: string): RepositoryDetail | null {
		return getRepository(this.#db, zodParse(id, repositoryId));
	}

	/**
	 * Gives a repository exactly these checks, which `open_pull_request` runs on an agent's work
	 * before it pushes it. The app calls it for an owner or admin only. Returns what the
	 * repository had before and has now, or null when the workspace has no such repository.
	 */
	setRepositoryChecks(repositoryId: string, checks: RepositoryChecksInput): ChecksSet | null {
		return this.#checks.set(repositoryId, checks);
	}

	/**
	 * The checks of the GitHub repository a conversation's sandbox has checked out, as they are set
	 * now. The runtime asks at each `open_pull_request`, by the id GitHub gave the repository, so
	 * the commands never come from the turn, the sandbox or the model.
	 */
	repositoryChecks(externalId: string): string[] {
		return this.#checks.ofExternal(externalId);
	}

	/**
	 * Opens a GitHub repository's code to MCP readers an owner or admin will name (AGT-324). The
	 * app calls it only for someone with sharing authority, whom `by` names, over the installation
	 * `installationId` whose authority it checked. Null when the workspace has no such repository
	 * the connection reaches; throws when another installation reaches it now, so the app checks
	 * again.
	 */
	openCodeReading(
		repositoryId: string,
		by: string,
		installationId: string,
	): { repository: string } | null {
		return this.#codeReaders.open(repositoryId, by, installationId);
	}

	/** Closes a repository's code to MCP readers and forgets every one of them. */
	closeCodeReading(repositoryId: string): boolean {
		return this.#codeReaders.close(repositoryId);
	}

	/**
	 * Lets a member or agent (`member:<id>`, `agent:<id>`) read an open repository's code. The app
	 * calls it for an owner or admin only, with the installation whose sharing authority it
	 * checked. Null when the repository is not open; throws when another installation reaches it
	 * now, so the app checks again.
	 */
	grantCodeReader(
		repositoryId: string,
		subject: string,
		by: string,
		installationId: string,
	): { grantId: string } | null {
		return this.#codeReaders.grant(repositoryId, subject, by, installationId);
	}

	revokeCodeReader(repositoryId: string, subject: string): boolean {
		return this.#codeReaders.revoke(repositoryId, subject);
	}

	/** Forgets every grant of a member who left or an agent deleted, so a return starts with none. */
	forgetCodeReader(subject: string): number {
		return this.#codeReaders.forget(subject);
	}

	/** Whether a repository's code is open and by whom; null for one MCP can never read. */
	codeReading(repositoryId: string): CodeReading | null {
		return this.#codeReaders.reading(repositoryId);
	}

	codeReaders(repositoryId: string): CodeReader[] {
		return this.#codeReaders.readers(repositoryId);
	}

	/**
	 * What a member or agent may read of one repository, or null. The app asks before every page it
	 * reads from GitHub and again before it answers, so a revocation stops the next page.
	 */
	codeAccess(repositoryId: string, subject: string): CodeAccess | null {
		return this.#codeReaders.access(repositoryId, subject);
	}

	codeRepositories(subject: string): CodeAccess[] {
		return this.#codeReaders.repositories(subject);
	}

	listAgents(): Agent[] {
		return this.#agents.list();
	}

	/** The chat list's agents in one read: the live Gateweave agents with their provider and model. */
	listRunnableAgents(): RunnableAgent[] {
		return this.#agents.listRunnable();
	}

	pauseAgent(agentId: string, by: string) {
		return this.#agents.pause(agentId, by);
	}

	resumeAgent(agentId: string): boolean {
		return this.#agents.resume(agentId);
	}

	/** The runtime's read: by id, so a removed agent's run under way still sees its pause. */
	agentPause(agentId: string) {
		return this.#agents.pauseState(agentId);
	}

	getAgent(agentId: string): AgentDetail | null {
		return this.#agents.get(agentId);
	}

	getAsset(assetId: string, version?: number): AssetDetail | null {
		const at = zodParse(optionalVersion, version);
		return getAsset(this.#db, zodParse(id, assetId), at);
	}

	getAssetVersion(assetId: string, version?: number): AssetVersion | null {
		const at = zodParse(optionalVersion, version);
		return getAssetVersion(this.#db, zodParse(id, assetId), at);
	}

	// Projects, which people manage.

	createProject(input: ProjectInput): Project {
		return this.#projects.create(input);
	}

	updateProject(projectId: string, patch: ProjectPatch): Project | null {
		return this.#projects.update(projectId, patch);
	}

	deleteProject(projectId: string): boolean {
		return this.#projects.delete(projectId);
	}

	setProjectRepositories(projectId: string, repositoryIds: string[]): Project | null {
		return this.#projects.setRepositories(projectId, repositoryIds);
	}

	// The library, which people manage.

	listLibrary(): LibraryEntry[] {
		return this.#library.list();
	}

	/** Copies a repository asset into the library. Returns the library asset's id. */
	addToLibrary(sourceAssetId: string, target: LibraryTarget): string {
		return this.#library.add(sourceAssetId, target);
	}

	/** Creates a library asset from text typed in the app. Returns its id. */
	createLibraryAsset(input: WrittenAssetInput): string {
		return this.#library.create(input);
	}

	/** Saves new text for a library asset's files. Returns the asset's current version. */
	editLibraryAsset(input: LibraryEditInput): number {
		return this.#library.edit(input);
	}

	removeFromLibrary(assetId: string): boolean {
		return this.#library.remove(assetId);
	}

	// Setups, which people manage.

	listSetups(): SetupEntry[] {
		return this.#setups.list();
	}

	getSetup(setupId: string): SetupDetail | null {
		return this.#setups.get(setupId);
	}

	createSetup(input: SetupInput): Setup {
		return this.#setups.create(input);
	}

	/**
	 * Creates a setup together with its assets: each is added to the library, or reused when the
	 * library already has these files, and pinned. Returns the setup's id.
	 */
	importSetup(input: SetupImportInput): string {
		return this.#setups.import(input);
	}

	updateSetup(setupId: string, input: SetupInput): Setup | null {
		return this.#setups.update(setupId, input);
	}

	deleteSetup(setupId: string): boolean {
		return this.#setups.delete(setupId);
	}

	setSetupAssets(setupId: string, pins: SetupPins): Setup | null {
		return this.#setups.setAssets(setupId, pins);
	}

	/**
	 * Opens a pull request that writes the setup into the repository, or gives the one still open
	 * a new commit. `setupUrl` links the pull request back to the setup's page.
	 */
	async applySetup(
		setupId: string,
		repositoryId: string,
		setupUrl?: string,
	): Promise<ApplyOutcome | ApplyRefusal> {
		return this.#setupApplications.applySetup(setupId, repositoryId, setupUrl);
	}

	// Agents run by Gateweave, which owners and admins define.

	createAgent(input: AgentDefinitionInput): Agent {
		return this.#agents.create(input);
	}

	updateAgent(
		agentId: string,
		input: AgentDefinitionUpdate,
		expectedRevision: number,
	): Agent | null {
		return this.#agents.update(agentId, input, expectedRevision);
	}

	/** Moves one pin to another version of its asset; the rest of the agent stays as it is. */
	moveAgentPin(agentId: string, pin: AgentPinInput): MovedPin | null {
		return this.#agents.movePin(agentId, pin);
	}

	removeAgent(agentId: string): boolean {
		return this.#agents.remove(agentId);
	}

	/** What the runtime reads at the start of a turn: the whole definition, in one read. */
	agentSnapshot(agentId: string): AgentSnapshot | null {
		return this.#agents.snapshot(agentId);
	}

	// Teams of agents run by Gateweave, which owners and admins arrange.

	listTeams(): TeamEntry[] {
		return this.#teams.list();
	}

	getTeam(teamId: string): TeamDetail | null {
		return this.#teams.get(teamId);
	}

	createTeam(input: NewTeamInput): Team {
		return this.#teams.create(input);
	}

	updateTeam(teamId: string, input: TeamInput): Team | null {
		return this.#teams.update(teamId, input);
	}

	/** Deletes a team with its triggers. */
	deleteTeam(teamId: string): boolean {
		return this.#teams.delete(teamId);
	}

	/** Gives a team these members, edges and lead, checked against the rules in `teams.ts`. */
	setTeamGraph(teamId: string, graph: TeamGraphInput): Team | null {
		return this.#teams.setGraph(teamId, graph);
	}

	// Environment sets, which owners and admins manage. Secret values go in and never come out:
	// the pages see which names have one, and only the environment area opens them.

	listEnvSets(): EnvSetEntry[] {
		return this.#environment.list();
	}

	/**
	 * When tying the values stored before ties failed, closing them, or null. For owners
	 * and admins, who enter those values again; why it failed is in the log, not here.
	 */
	secretTiesFailedAt(): number | null {
		return this.#environment.secretTiesFailedAt();
	}

	/** Creates a set. Returns its id. */
	createEnvSet(input: EnvSetInput): string {
		return this.#environment.create(input);
	}

	/** Saves a set's variables and secret names as its next version. Returns its current version. */
	editEnvSet(input: EnvSetEditInput): number {
		return this.#environment.edit(input);
	}

	// MCP servers in the library, written through their settings so that headers only name
	// variables of an environment set.

	/** Adds a remote MCP server to the library. Returns its id. */
	createMcpServer(input: McpServerInput): string {
		return this.#mcpServers.create(input);
	}

	/** Saves a library MCP server's settings as its next version. Returns its current version. */
	editMcpServer(input: McpServerEditInput): number {
		return this.#mcpServers.edit(input);
	}

	/** The live library MCP servers with how an agent reaches each, who pins it and its last check. */
	listMcpServers(): McpServerEntry[] {
		return this.#mcpServers.list();
	}

	/**
	 * A server as a check connects to it, headers filled in from the environment set of an agent
	 * that pins it: for the runtime alone, like `beginTurn`. No server function may return it
	 * to a browser. Null when no live library MCP server has this id.
	 */
	async mcpCheckTarget(assetId: string, agentId?: string): Promise<TurnMcpServer | null> {
		return this.#mcpServers.checkTarget(assetId, agentId);
	}

	// MCP servers connected through OAuth (`./mcp-oauth.ts`). These are for the app's
	// server functions and its OAuth provider alone; none returns a secret to a page.

	/**
	 * Starts connecting a library server through OAuth, for `by`: a fresh, single-use state, bound
	 * to them. Refused for a server that is not a remote one in the library.
	 */
	mcpOAuthBegin(
		assetId: string,
		by: string,
	): { state: string; serverUrl: string } | ProviderRefusal {
		return this.#mcpServers.oauthBegin(assetId, by);
	}

	/** Uses up the flow's state as the server sends it back: true when it is good, for `by`. */
	mcpOAuthTakeState(assetId: string, state: string, by: string): boolean {
		return this.#mcpServers.oauthTakeState(assetId, state, by);
	}

	// Connecting Track in one step (`./track-connect.ts`). For the app's server code
	// alone: what comes back is never for a page.

	/**
	 * Keeps what `by` chose before their browser leaves for Track, after the rules the setup will
	 * apply have been tried on it. Hands back the state to send, the verifier whose hash goes with
	 * it, and the reserved id for the trigger or the reporting destination.
	 */
	async trackConnectBegin(
		input: TrackPendingInput,
		by: string,
	): Promise<{ state: string; verifier: string; triggerId: string } | ProviderRefusal> {
		return this.#trackSources.trackConnectBegin(input, by);
	}

	/**
	 * Takes the connection a state names, used up whatever comes of it: null unless `by` started
	 * it and it is still good. The verifier comes back opened, for the one exchange.
	 */
	async trackConnectTake(
		state: string,
		by: string,
	): Promise<{ choices: TrackPendingChoices; triggerId: string; verifier: string } | null> {
		return this.#trackSources.trackConnectTake(state, by);
	}

	listTrackSources() {
		return this.#trackSources.listTrackSources();
	}

	/** Reconciles an interrupted save using only the immutable Track identity. */
	hasTrackSource(input: TrackSourceLocator): boolean {
		return this.#trackSources.hasTrackSource(input);
	}

	async saveTrackSource(
		connectionId: string,
		input: TrackSourceSave,
	): Promise<"saved" | "duplicate" | "refused"> {
		return this.#trackSources.saveTrackSource(connectionId, input);
	}

	removeTrackSource(connectionId: string): boolean {
		return this.#trackSources.removeTrackSource(connectionId);
	}

	/** A workspace-wide lease lets concurrent pages reuse one OAuth health check. */
	mcpHealthClaim(
		assetId: string,
		agentId?: string,
	):
		| {
				kind: "cached";
				state: "connected" | "needs-reconnecting" | "could-not-check";
				checkedAt: number;
				reason?: string;
		  }
		| { kind: "busy" }
		| { kind: "claimed"; generation: number; lease: string } {
		return this.#mcpServers.healthClaim(assetId, agentId);
	}

	mcpHealthComplete(
		assetId: string,
		result: { state: "connected" | "needs-reconnecting" | "could-not-check"; reason?: string },
		generation: number,
		lease: string,
		checkedAt = Date.now(),
		agentId?: string,
	): boolean {
		return this.#mcpServers.healthComplete(assetId, result, generation, lease, checkedAt, agentId);
	}

	mcpHealthRelease(assetId: string, lease: string): void {
		this.#mcpServers.healthRelease(assetId, lease);
	}

	mcpHealthInvalidate(assetId: string): void {
		this.#mcpServers.healthInvalidate(assetId);
	}

	mcpRefreshClaim(assetId: string): { kind: "claimed"; lease: string } | { kind: "busy" } {
		return this.#mcpServers.refreshClaim(assetId);
	}

	mcpRefreshRelease(assetId: string, lease: string): void {
		this.#mcpServers.refreshRelease(assetId, lease);
	}

	/** What the OAuth client kept for a server, opened only in server-side memory. */
	async mcpOAuthOpen(assetId: string): Promise<McpOAuthOpened | null> {
		return this.#mcpServers.oauthOpen(assetId);
	}

	/** Keeps, sealed, what the OAuth client saves for a server; null clears a part. */
	async mcpOAuthSave(assetId: string, parts: McpOAuthParts): Promise<boolean> {
		return this.#mcpServers.oauthSave(assetId, parts);
	}

	/** Marks a server connected by `by`, once the flow kept its first tokens. */
	mcpOAuthConnected(assetId: string, by: string): void {
		this.#mcpServers.oauthConnected(assetId, by);
	}

	/** Forgets a server's OAuth connection. False when it had none. */
	mcpOAuthDisconnect(assetId: string): boolean {
		return this.#mcpServers.oauthDisconnect(assetId);
	}

	/** Keeps how checking a server went as its last check. Null when it is not in the library. */
	recordMcpCheck(assetId: string, result: McpCheckResult, actorId?: string): McpCheck | null {
		return this.#mcpTools.recordCheck(assetId, result, actorId);
	}

	/** The workspace's policy for changed MCP tool definitions. */
	getMcpToolPolicy(): McpToolPolicy {
		return this.#mcpTools.policy();
	}

	/** Saves the workspace's policy for changed MCP tool definitions. */
	setMcpToolPolicy(autoAccept: boolean, setBy: string): McpToolPolicy {
		return this.#mcpTools.setPolicy(autoAccept, setBy);
	}

	/**
	 * Reconciles the definitions a turn observed with the server's pin, for the runtime alone.
	 * Returns the accepted digests after the reconciliation, so an automatic acceptance takes
	 * effect in the same turn while a held difference stays out of it.
	 */
	observeMcpTools(
		input: McpToolObservationInput,
	): Pick<McpToolObservationOutcome, "refs" | "state"> | null {
		return this.#mcpTools.observe(input);
	}

	/** Accepts a server version's waiting tool definitions. Null when none wait. */
	acceptMcpToolPin(assetId: string, version: number, pendingDigest: string, acceptedBy: string) {
		return this.#mcpTools.accept(assetId, version, pendingDigest, acceptedBy);
	}

	// Rules on MCP tool calls. Owners and admins write them; the audit event carries the rule's
	// id and effect only, never its conditions.

	listToolRules(): ToolRule[] {
		return listToolRules(this.#db);
	}

	/** The rules with their liveness, for the page: an inert one can never fire again. */
	listToolRuleStates(): ToolRuleState[] {
		return listToolRuleStates(this.#db, Date.now());
	}

	/**
	 * Counts one call under its daily limits, before it runs: all of them or none. For the runtime
	 * only, which has already matched the rules against the call's arguments.
	 */
	consumeToolLimits(request: ToolLimitRequest): ToolLimitVerdict {
		return this.#write(() => consumeToolLimits(this.#db, request, Date.now()));
	}

	createToolRule(input: ToolRuleInput, by: string): string {
		const id = this.#write(() => createToolRule(this.#db, input, Date.now(), by));
		this.#noteToolRuleEvent({ action: "created", ruleId: id, effect: input.effect, by });
		return id;
	}

	editToolRule(id: string, input: ToolRuleInput, by: string): void {
		this.#write(() => editToolRule(this.#db, id, input));
		this.#noteToolRuleEvent({ action: "edited", ruleId: id, effect: input.effect, by });
	}

	deleteToolRule(id: string, by: string): void {
		const rule = listToolRules(this.#db).find((rule) => rule.id === id);
		this.#write(() => deleteToolRule(this.#db, id));
		if (rule) this.#noteToolRuleEvent({ action: "deleted", ruleId: id, effect: rule.effect, by });
	}

	/** Passes a rule event on to the audit log. The rule write stands whether or not that works. */
	#noteToolRuleEvent(event: ToolRuleEvent): void {
		this.ctx.waitUntil(
			this.toolRuleChanged(event).catch((error: unknown) => {
				console.error(`registry: a tool rule's ${event.action} was not audited`, error);
			}),
		);
	}

	/**
	 * A rule on MCP tool calls was created, edited or deleted. The audit log is the app's, in D1,
	 * which this package cannot reach: the app's Worker exports a `RegistryDO` that writes it
	 * there (`apps/web/src/server/registry-do.ts`).
	 */
	protected async toolRuleChanged(_event: ToolRuleEvent): Promise<void> {}

	/** Stores a secret's value, sealed, in place of the earlier one. */
	async setEnvSecret(input: EnvSecretInput, setBy: string): Promise<EnvSecret | EnvRefusal> {
		return this.#environment.setSecret(input, setBy);
	}

	/** Removes a stored value, even one for a name the set no longer declares. */
	removeEnvSecret(assetId: string, name: string): boolean {
		return this.#environment.removeSecret(assetId, name);
	}

	// Conversations with agents run by Gateweave. Each is private to the member who started it,
	// whose user id every call but the runtime's carries.

	/** Null when there is no such agent to talk to. */
	startConversation(agentId: string, startedBy: string): Conversation | null {
		return this.#conversations.start(agentId, startedBy);
	}

	/** Null when there is no such team, or its lead was removed. */
	startTeamConversation(teamId: string, startedBy: string): Conversation | null {
		return this.#conversations.startTeam(teamId, startedBy);
	}

	listConversations(startedBy: string, agentId?: string): Conversation[] {
		return this.#conversations.list(startedBy, agentId);
	}

	/** Reads for Gateweave Backup, run together and rolled back (`./backup.ts`). */
	backupRead(statements: unknown): BackupRow[][] {
		return this.#backup.read(statements);
	}

	/**
	 * Every conversation's id, those a team's agent or a trigger started included, for a backup to
	 * read each one's Durable Object. Unlike `conversationIds`, not those waiting to be destroyed,
	 * which were deleted. Ids only: whose they are stays here.
	 */
	backupConversations(): string[] {
		return this.#backup.conversationIds();
	}

	/** Whether a conversation is in the index, so a backup never wakes one that isn't. */
	backupHasConversation(conversationId: unknown): boolean {
		return this.#backup.hasConversation(conversationId);
	}

	getConversation(conversationId: string, startedBy: string): Conversation | null {
		return this.#conversations.get(conversationId, startedBy);
	}

	/**
	 * Forgets the conversation and the ones its nested turns ran in, and returns all their ids; the
	 * caller clears their messages and traces from the runtime. Their runs stay, without them, so
	 * the workspace's usage stays counted.
	 */
	removeConversation(conversationId: string, startedBy: string): string[] {
		return this.#conversations.remove(conversationId, startedBy);
	}

	/**
	 * Has the workspace forget someone whose account is gone (`forget.ts`). Once this has answered,
	 * the work is the alarm's and survives anything. It can be asked again without harm.
	 */
	async forgetPerson(userId: string): Promise<void> {
		const person = zodParse(id, userId);
		this.#write(() => {
			queueConversationsOf(this.#db, person, Date.now());
			forgetMemoriesOf(this.#db, person);
		});
		await this.#scheduleAlarm();
	}

	/** A page of the workspace's memory in one state, for the Memory page (`./memory.ts`). */
	listMemories(filter: MemoryFilter): MemoryPage {
		return this.#memory.list(filter);
	}

	/**
	 * Adds a memory a person typed, which is trusted. `by` is their user id: the app's server
	 * function names it after checking that they are an owner or admin, as for the calls below.
	 */
	addMemory(input: MemoryInput, by: string): Memory | MemoryRefusal {
		return this.#memory.add(input, by);
	}

	/** Null when there is no such memory. Editing one that waits does not approve it. */
	editMemory(input: MemoryEditInput, by: string): Memory | MemoryRefusal | null {
		return this.#memory.edit(input, by);
	}

	/** Makes a memory that waits trusted, so agents recall it. Null when there is none. */
	approveMemory(memoryId: string, by: string): Memory | MemoryRefusal | null {
		return this.#memory.approve(memoryId, by);
	}

	/** Removes a memory that waits. Null when there is none. */
	dismissMemory(memoryId: string): Memory | MemoryRefusal | null {
		return this.#memory.dismiss(memoryId);
	}

	/** Removes a memory, from the index too. Returns it as it was; null when there was none. */
	deleteMemory(memoryId: string): Memory | null {
		return this.#memory.delete(memoryId);
	}

	/**
	 * An agent's `remember`, for the runtime alone, which names only the run the tool was called
	 * in. The registry reads from that run's row which agent it is and what started it, and decides
	 * from that and from what the memory is about whether it is trusted or waits for an owner or
	 * admin: a caller cannot say.
	 */
	rememberInRun(runId: string, input: RememberInput): RememberOutcome | MemoryRefusal {
		return this.#memory.remember(runId, input);
	}

	/** An agent's `recall`, for the runtime alone: trusted memories its run's agent may see. */
	recallInRun(runId: string, input: RecallInput): RecallOutcome | MemoryRefusal {
		return this.#memory.recall(runId, input);
	}

	/** An agent's `forget`, for the runtime alone: only what its run's agent wrote itself. */
	forgetInRun(runId: string, memoryId: string): { forgotten: true } | MemoryRefusal {
		return this.#memory.forget(runId, memoryId);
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
		// A pause or limit refusal is a turn's outcome too: record it where the person looks
		// for what became of their message. Other refusals still say why only in the conversation.
		const decline = (refusal: TurnRefusal): ProviderRefusal => {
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
		};
		if (agentPause(this.#db, agent.agentId)) {
			return this.#write(() => decline(refused(PAUSED_AGENT)));
		}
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
		const prepared = await this.#prepareTurn(conversation, agent, position, true, {
			observeSetup:
				typeof plannedSetup === "string"
					? undefined
					: () => {
							const current = candidate(plannedSetup.manifest.instructions);
							matchesPrepared = typeof current !== "string" && current.stamp === plannedSetup.stamp;
						},
		});
		if ("status" in prepared) return this.#write(() => decline(prepared));
		const caseRefusal = (reason: string) => refused(`This case cannot be run: ${reason}`);
		const evaluate = (): RunEvaluationSetup => {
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
		// The limits decide again as the run begins: other turns may have begun while this one
		// awaited.
		const turn = this.#write((): ConversationTurn | ProviderRefusal => {
			if (agentPause(this.#db, agent.agentId)) return decline(refused(PAUSED_AGENT));
			const cap = this.#budget.providerAdmissionRefusal(agent);
			if (cap) return decline(cap);
			const over = prepared.sandbox ? this.#budget.sandboxLimitRefusal(conversation, agent) : null;
			if (over) return decline(over);
			const replayOf =
				parties.replayOf !== null && !hasRuns(this.#db, conversation) ? parties.replayOf : null;
			const setup = evaluate();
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
		});
		if (!("status" in turn)) await this.#scheduleAlarm();
		return turn;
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
		let reservation = delivery.trackReport;
		let queued: PendingTrackReport | undefined;
		let report: PendingTrackReport | undefined;
		const decline = (refusal: TurnRefusal) => {
			settleDelivery(this.#db, delivery, { error: refusal.message });
			if (reservation && !reservation.refused) {
				const now = Date.now();
				report = this.#queueTrackReport(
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
			this.#publishTrackReports(report);
			return result;
		};
		if (mail && !triggerRow(this.#db, delivery.triggerId)?.active) {
			return settle(refused("The Mail receiver is paused"));
		}
		const pilotRefusal = (): TurnRefusal | null => {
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
		};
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
		const result = this.#write((): ConversationTurn | ProviderRefusal => {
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
				queued = this.#queueTrackReport(trackQueuedReport(reservation), now);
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
				...(mailDrafts && { mailDrafts }),
				triggerPrompt: release?.execution?.prompt ?? triggerRow(this.#db, triggerId)?.prompt,
			});
		});
		this.#publishTrackReports(queued, report);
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

	/** Test harnesses may hold a prepared callback here; the write still decides against live state. */
	protected async beforeTriggerStart(): Promise<void> {}

	protected currentReleaseScope(): ReleasePilotScope | null {
		return readReleaseScope((this.env as ReleaseLinkEnv).AGENTS_RELEASE_PILOT);
	}

	#scriptedReleaseMode(triggerId: string, scope = this.currentReleaseScope()) {
		return scriptedReleaseMode(this.env as ReleaseLinkEnv, scope, this.ctx.id.name, triggerId);
	}

	#scopeOwnsRelease(
		scope: ReleasePilotScope | null,
		release: typeof schema.releaseReceipts.$inferSelect,
	) {
		return (
			!!scope &&
			scope.workspaceId === this.ctx.id.name &&
			scope.triggerId === release.triggerId &&
			scope.repository === release.repository &&
			scope.flowRevision === release.flowRevision
		);
	}

	/** Read-only proof for the Runtime, after the trigger's run and receipt commit together. */
	scriptedReleaseScopeForRun(
		runId: string,
		conversationId: string,
		agentId: string,
	): ReleasePilotScope | null {
		const { runs, releaseReceipts } = schema;
		const release = this.#db
			.select({ receipt: releaseReceipts })
			.from(releaseReceipts)
			.innerJoin(
				runs,
				and(eq(runs.id, releaseReceipts.runId), eq(runs.triggerId, releaseReceipts.triggerId)),
			)
			.where(
				and(
					eq(runs.id, zodParse(id, runId)),
					eq(runs.conversationId, zodParse(id, conversationId)),
					eq(runs.agentId, zodParse(id, agentId)),
					eq(runs.status, "running"),
					eq(runs.provider, RELEASE_SCRIPT_PROVIDER),
					eq(runs.model, RELEASE_SCRIPT_MODEL),
				),
			)
			.get()?.receipt;
		if (!release?.execution?.scripted || release.execution.agentId !== agentId) return null;
		const scope = this.currentReleaseScope();
		if (
			this.workspaceIsDeleted() ||
			this.#scriptedReleaseMode(release.triggerId, scope) !== "scripted" ||
			!this.#scopeOwnsRelease(scope, release) ||
			agentPause(this.#db, agentId)
		)
			return null;
		const parties = conversationParties(this.#db, conversationId);
		if (
			parties?.triggerId !== release.triggerId ||
			parties.teamId !== null ||
			parties.agentId !== agentId
		)
			return null;
		const trigger = triggerRow(this.#db, release.triggerId);
		return trigger?.active && matchesScriptedExecution(this.#db, trigger, release) ? scope : null;
	}

	#releaseLinkSettings() {
		return releaseLinkSettings(this.env as ReleaseLinkEnv, this.currentReleaseScope());
	}

	/** The private service entrypoint checks the workspace's current location in D1 first. */
	releaseLinkAcknowledged(workspaceId: string, releaseKey: string): boolean {
		const settings = this.#releaseLinkSettings();
		if (
			workspaceId !== this.ctx.id.name ||
			!settings ||
			!mappedRelease(settings, workspaceId, releaseKey) ||
			moveStateNow(this.ctx.storage, Date.now()) ||
			this.workspaceIsDeleted()
		)
			return false;
		const link = releaseLinkOf(this.#db, releaseKey);
		return (
			!!link &&
			link.acknowledgedAt !== null &&
			ownsReleaseLink(this.#db, settings, workspaceId, link)
		);
	}

	/**
	 * What the review a conversation was opened for is of, for the runtime alone: the repository to
	 * check out, the pull request and the head it is reviewed at. Null once the review has had its
	 * run, or when the conversation is not a review's.
	 */
	reviewDelivery(conversationId: string, attemptId?: string): ReviewDelivery | null {
		return this.#pullRequestReviews.reviewDelivery(conversationId, attemptId);
	}

	/**
	 * Ends a review as never reviewed, with why: the pull request closed, its head is gone, or its
	 * diff is too large. For the runtime alone. False when the conversation has no such review.
	 */
	skipReviewOf(conversationId: string, reason: string): boolean {
		return this.#pullRequestReviews.skipReviewOf(conversationId, reason);
	}

	/** Keeps what a review found, as counts, while its run goes. For the runtime alone. */
	recordReviewCounts(runId: string, counts: ReviewCounts): boolean {
		return this.#pullRequestReviews.recordReviewCounts(runId, counts);
	}

	/** The workspace's reviews of pull requests, the oldest first. */
	listPullRequestReviews(): PullRequestReview[] {
		return this.#pullRequestReviews.listPullRequestReviews();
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
			if (!outsideTaskOf(this.#db, conversation)) {
				return refused("This task has had its run already");
			}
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
			return publicTurn(prepared, runId);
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
	 * Writes the history a sample workspace opens with: past conversations and runs, a merged setup
	 * and a wiki (`./sample.ts`). For the app's public demo alone; anywhere else it throws, since
	 * nothing else may write runs that never ran or pull requests nobody merged.
	 */
	importSample(sample: SampleInput): void {
		if (!this.sampleAllowed()) throw new Error("This server does not take sample data");
		this.#write(() => importSample(this.#db, sample));
	}

	/** Whether `importSample` may write. Only the app's public demo says yes. */
	protected sampleAllowed(): boolean {
		return false;
	}

	/**
	 * Whether turns answer with the runtime's stand-in for the model, reaching nothing outside: no
	 * key is opened and no MCP server connected. Only the app's public demo says yes, where its
	 * ConversationAgent puts a scripted model in the provider's place.
	 */
	protected standInTurns(): boolean {
		return false;
	}

	/** The minutes the deployment's sandboxes stay up without a request (`SANDBOX_IDLE_MINUTES`). */
	#idleMinutes(): number {
		return sandboxIdleMinutes(this.env as SandboxSettings);
	}

	/** Closes a run the runtime began with `beginTurn`. False when it was closed already. */
	finishRun(runId: string, finish: RunFinish & { wouldRefuse?: WouldRefuseCounts }): boolean {
		const run = zodParse(id, runId);
		const data = zodParse(runFinish, finish);
		const counts = zodParse(v.optional(wouldRefuseCounts), finish.wouldRefuse);
		const { monthlyBudget, monthlyMinutes } = sandboxLimits(this.env as SandboxSettings);
		const cap = monthlyMinutes ?? 0;
		let report: PendingTrackReport | undefined;
		let hadSandbox = false;
		let minutesPassed: SandboxMinutesPassed[] = [];
		let capPassed: ModelKeyCapPassed[] = [];
		let usageChecks: { month: UtcMonth; now: number }[] = [];
		const closed = this.#write(() => {
			if (!finishRun(this.#db, run, data)) return false;
			const ended = Date.now();
			// A review's run settles its row; a run that recorded a pull request makes its reviews.
			finishReviewRun(this.#db, run, data, ended);
			queueReviews(this.#db, run, ended);
			const reporting = this.#db
				.select({ association: schema.runs.trackReport, startedAt: schema.runs.startedAt })
				.from(schema.runs)
				.where(eq(schema.runs.id, run))
				.get();
			if (reporting?.association) {
				const now = Date.now();
				report = this.#queueTrackReport(
					trackFinishReport(run, reporting.association, reporting.startedAt, data, now),
					now,
				);
			}
			hadSandbox = (monthlyBudget !== null || cap > 0) && runHadSandbox(this.#db, run);
			if (hadSandbox) {
				usageChecks = this.#sandboxUsageChecks(reporting?.startedAt ?? ended, ended);
				if (cap > 0) {
					minutesPassed = usageChecks.flatMap(({ month, now }) =>
						this.#sandboxMinutesAlerts(cap, month, now),
					);
				}
				if (monthlyBudget !== null) {
					for (const check of usageChecks) {
						this.ctx.storage.kv.put(settlementKey(check.month.name, run), {
							month: check.month,
							retryAt: ended + SANDBOX_SETTLEMENT_RETRY_MS,
						});
					}
				}
			}
			const finished = this.#db
				.select({ provider: schema.runs.provider })
				.from(schema.runs)
				.where(eq(schema.runs.id, run))
				.get();
			if (
				finished &&
				finished.provider !== RELEASE_SCRIPT_PROVIDER &&
				isKeyedProvider(finished.provider)
			) {
				capPassed = this.#modelKeyCapAlerts(reporting?.startedAt ?? Date.now());
			}
			return true;
		});
		this.#publishTrackReports(report);
		// The alarm admits what was queued, and a finished run no longer needs its expiry wake.
		if (closed) this.ctx.waitUntil(this.#scheduleAlarm());
		if (closed) {
			const done = getRun(this.#db, run, this.#idleMinutes());
			// Each registry is named for its workspace (`registryFor` in the app).
			if (done)
				this.recordUsage(usagePoint(this.ctx.id.name ?? this.ctx.id.toString(), done, counts));
		}
		if (minutesPassed.length > 0) this.ctx.waitUntil(this.#notifySandboxMinutes(minutesPassed));
		if (capPassed.length > 0) this.ctx.waitUntil(this.#notifyModelKeyCapPassed(capPassed));
		if (hadSandbox && monthlyBudget !== null) {
			// The run is closed whatever the meter says. Each settlement stays pending until the
			// meter confirms it, so a failed RPC is retried rather than leaving the reservation held.
			for (const check of usageChecks) {
				this.ctx.waitUntil(
					this.#settleSandboxMeter(monthlyBudget, check, run).catch((error: unknown) => {
						console.error("registry: the sandbox meter did not answer", error);
					}),
				);
			}
		}
		return closed;
	}

	/**
	 * US dollars the workspace's runs spent on Workers AI today (UTC), at its list prices, for the
	 * deployment's daily limit. The deployment pays for them.
	 */
	workersAiSpentToday(): number {
		return this.#budget.workersAiSpentToday();
	}

	/** Seconds of sandbox time the workspace's conversations use today (UTC), for its limit. */
	sandboxSecondsToday(): number {
		return this.#budget.sandboxSecondsToday();
	}

	/** Seconds of sandbox time the workspace's conversations use this month (UTC), for its limit. */
	sandboxSecondsThisMonth(): number {
		return this.#budget.sandboxSecondsThisMonth();
	}

	/**
	 * Puts on a run the pull request its turn opened or pushed to from the sandbox, for the Runs
	 * page. False when the run is not going.
	 */
	recordRunPullRequest(runId: string, pullRequest: RunPullRequestInput): boolean {
		const run = zodParse(id, runId);
		const data = zodParse(runPullRequest, pullRequest);
		return this.#write(() => recordRunPullRequest(this.#db, run, data));
	}

	/** The close retention record of one pull request, when it is still keeping evidence. */
	#pullRequestEvidenceRetention(repository: string, number: number): EvidenceRetention | null {
		const parsed = v.safeParse(
			evidenceRetention,
			this.ctx.storage.kv.get(evidenceRetentionKey(repository, number)),
		);
		if (!parsed.success) return null;
		if (parsed.output.repository !== repository || parsed.output.number !== number) return null;
		return parsed.output;
	}

	/**
	 * Deletes a bounded share of evidence whose unmerged close retention has lapsed, while keeping
	 * the lapsed close as a durable fence. True when the retention had lapsed, so a late comparison
	 * cannot revive evidence for a pull request that stayed closed. The caller holds this object's
	 * synchronous write transaction.
	 */
	#expirePullRequestEvidenceRetention(repository: string, number: number, now: number): boolean {
		const retention = this.#pullRequestEvidenceRetention(repository, number);
		if (!retention || retention.expiresAt > now) return false;
		if (retention.sweptAt !== undefined) return true;
		const deleted = deleteEvidenceKeysUpTo(
			this.ctx.storage,
			repository,
			number,
			EVIDENCE_DELETIONS_PER_ALARM,
		);
		if (!deleted.remaining) this.#completePullRequestEvidenceSweep(retention, now);
		return true;
	}

	/**
	 * Finishes a bounded expired-close deletion. An authoritative open lifts the fence once the old
	 * evidence is gone; anything else keeps the swept close as a fence against late writes.
	 */
	#completePullRequestEvidenceSweep(retention: EvidenceRetention, now: number): void {
		const key = evidenceRetentionKey(retention.repository, retention.number);
		this.ctx.storage.kv.delete(
			evidenceRetentionExpiryKey(retention.repository, retention.number, retention.expiresAt),
		);
		const lifecycle = v.safeParse(
			pullRequestLifecycle,
			this.ctx.storage.kv.get(pullRequestLifecycleKey(retention.repository, retention.number)),
		);
		if (lifecycle.success && lifecycle.output.state === "open") {
			this.ctx.storage.kv.delete(key);
			return;
		}
		this.ctx.storage.kv.put(key, { ...retention, sweptAt: now });
	}

	/** Sweeps lapsed unmerged-close retentions with bounded key enumeration and deletion. */
	#sweepPullRequestEvidenceRetentions(now: number): void {
		this.#write(() => {
			let deletionsLeft = EVIDENCE_DELETIONS_PER_ALARM;
			for (const [indexKey, retentionKey] of [
				...this.ctx.storage.kv.list<string>({
					prefix: EVIDENCE_RETENTION_EXPIRY_PREFIX,
					limit: EVIDENCE_RETENTIONS_PER_ALARM,
				}),
			]) {
				const expiresAt = evidenceRetentionExpiryAt(indexKey);
				if (expiresAt === null) {
					this.ctx.storage.kv.delete(indexKey);
					continue;
				}
				if (expiresAt > now) break;
				const retention = v.safeParse(evidenceRetention, this.ctx.storage.kv.get(retentionKey));
				if (!retention.success || retention.output.sweptAt !== undefined) {
					this.ctx.storage.kv.delete(indexKey);
					continue;
				}
				const deleted = deleteEvidenceKeysUpTo(
					this.ctx.storage,
					retention.output.repository,
					retention.output.number,
					deletionsLeft,
				);
				deletionsLeft -= deleted.deleted;
				if (!deleted.remaining) this.#completePullRequestEvidenceSweep(retention.output, now);
				if (deletionsLeft <= 0) break;
			}
		});
	}

	/** The next due lifecycle reconciliation, or null when none is waiting. */
	#nextPullRequestReconciliationAt(): number | null {
		for (const [key] of this.ctx.storage.kv.list({
			prefix: PULL_REQUEST_RECONCILIATION_DUE_PREFIX,
			limit: 1,
		})) {
			return pullRequestReconciliationDueAt(key);
		}
		return null;
	}

	/** The next unswept close-retention expiry, or null when none is waiting. */
	#nextPullRequestEvidenceRetentionAt(): number | null {
		for (const [key] of this.ctx.storage.kv.list({
			prefix: EVIDENCE_RETENTION_EXPIRY_PREFIX,
			limit: 1,
		})) {
			return evidenceRetentionExpiryAt(key);
		}
		return null;
	}

	/** Records that a particular head still lacks trusted oracle evidence after the tool compared it. */
	recordPullRequestEvidence(
		externalId: string,
		number: number,
		head: string,
		missingWhy: boolean,
	): Promise<void> {
		const repository = this.#liveRepositoryOf("github", externalId);
		if (!repository) throw new Error("The pull request's repository is no longer connected");
		const repositoryRow = this.#db
			.select({ installationId: schema.repositories.installationId })
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repository))
			.get();
		const key = evidenceKey(repository, number, head);
		const missing = zodParse(flag, missingWhy);
		let draining = false;
		this.#write(() => {
			const now = Date.now();
			if (moveStateNow(this.ctx.storage, now)) throw new Error(MOVING_MESSAGE);
			if (this.#expirePullRequestEvidenceRetention(repository, number, now)) {
				const retention = this.#pullRequestEvidenceRetention(repository, number);
				if (retention) {
					const lifecycle = v.safeParse(
						pullRequestLifecycle,
						this.ctx.storage.kv.get(pullRequestLifecycleKey(repository, number)),
					);
					// A reopened pull request whose expired tail is still draining must not have its
					// first fresh comparison acknowledged and dropped: the runtime outbox retries this.
					// The deletions above must still commit, so the retry signal is raised only after
					// this synchronous transaction finishes.
					if (lifecycle.success && lifecycle.output.state === "open") draining = true;
					if (
						repositoryRow?.installationId &&
						this.ctx.storage.kv.get(
							pullRequestReconciliationKey(repositoryRow.installationId, externalId, number),
						) !== undefined
					)
						draining = true;
					return;
				}
			}
			if (this.ctx.storage.kv.get(mergedEvidenceKey(repository, number)) === true) return;
			// False is evidence too: it separates a head Gateweave compared and cleared from one
			// whose evidence has not reached the registry yet.
			this.ctx.storage.kv.put(key, missing);
			if (githubSetUp(this.env as SourceEnv)) this.#evidenceStatus.queue(externalId, head, number);
		});
		if (draining) throw new Error("Pull request evidence retention is still draining; retry");
		if (!githubSetUp(this.env as SourceEnv)) return Promise.resolve();
		return this.#scheduleAlarm();
	}

	/** Test-hook: makes one close retention due now. Real deployments never set the harness flag. */
	testExpirePullRequestEvidenceRetention(externalId: string, pullNumber: number): boolean {
		if (!(this.env as { AGENTS_TEST_HARNESS?: string }).AGENTS_TEST_HARNESS) return false;
		const repository = this.#liveRepositoryOf("github", externalId);
		if (!repository) return false;
		const number = zodParse(positiveWhole, pullNumber);
		return this.#write(() => {
			const retention = this.#pullRequestEvidenceRetention(repository, number);
			if (!retention) return false;
			const expiresAt = Date.now() - 1;
			this.ctx.storage.kv.delete(
				evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
			);
			this.ctx.storage.kv.put(evidenceRetentionKey(repository, number), {
				...retention,
				expiresAt,
			});
			this.ctx.storage.kv.put(
				evidenceRetentionExpiryKey(repository, number, expiresAt),
				evidenceRetentionKey(repository, number),
			);
			return true;
		});
	}

	/**
	 * The trusted evidence state of one exact pull request head: true when its why is missing,
	 * false when Gateweave compared and cleared it, and null when no record has arrived.
	 */
	pullRequestEvidence(
		externalId: string,
		number: number,
		head: string,
	): { owner: string; name: string; missingWhy: boolean | null } | null {
		const repository = this.#liveRepositoryOf("github", externalId);
		if (!repository) return null;
		const found = this.#db
			.select({ owner: schema.repositories.owner, name: schema.repositories.name })
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repository))
			.get();
		if (!found) return null;
		const retention = this.#pullRequestEvidenceRetention(repository, number);
		const missingWhy =
			retention && retention.expiresAt <= Date.now()
				? null
				: (this.ctx.storage.kv.get<boolean>(evidenceKey(repository, number, head)) ?? null);
		return { ...found, missingWhy };
	}

	/** The linked repository only when this pull request's head lacks evidence required by the tool. */
	pullRequestNeedingEvidence(
		externalId: string,
		number: number,
		head: string,
	): { owner: string; name: string } | null {
		const found = this.pullRequestEvidence(externalId, number, head);
		return found?.missingWhy === true ? { owner: found.owner, name: found.name } : null;
	}

	// Runs, for the Runs page and the Overview. Runs cut short and never reported are closed first.

	/** Expire interrupted runs inside the caller's synchronous write, queueing their Track outcome. */
	#expireRunsInWrite(now: number): PendingTrackReport[] {
		return expireRuns(this.#db, now).flatMap((expired) => {
			if (!expired.trackReport) return [];
			const finish: Required<RunFinish> = {
				status: "interrupted",
				error: "The run did not report back",
				steps: 0,
				inputTokens: 0,
				outputTokens: 0,
				cachedInputTokens: 0,
				cost: null,
				endedAt: now,
			};
			const report = this.#queueTrackReport(
				trackFinishReport(expired.id, expired.trackReport, expired.startedAt, finish, now),
				now,
			);
			return report ? [report] : [];
		});
	}

	/** Expire interrupted runs outside run-history reads, and publish the outcomes that queued. */
	#sweepExpiredRuns(): void {
		const reports = this.#write(() => this.#expireRunsInWrite(Date.now()));
		this.#publishTrackReports(...reports);
	}

	/** Reads runs after expiring interrupted ones, and reports their interruption to Track. */
	#withExpiredRuns<T>(read: () => T): T {
		let reports: PendingTrackReport[] = [];
		const result = this.#write(() => {
			reports = this.#expireRunsInWrite(Date.now());
			return read();
		});
		this.#publishTrackReports(...reports);
		return result;
	}

	/**
	 * The latest runs people's messages started, a page at a time, with the runs nested under each
	 * in its total; one member's with `startedBy`.
	 */
	listRuns(options: { startedBy?: string; before?: RunCursor } = {}): TotaledRun[] {
		return this.#runInspection.listRuns(options);
	}

	getRun(runId: string): TotaledRun | null {
		return this.#runInspection.getRun(runId);
	}

	/** Records one chunk of a run's gateway MCP calls. Idempotent by trace-span id. */
	recordToolCalls(runId: string, calls: ToolCallReport[]): boolean {
		return this.#runInspection.recordToolCalls(runId, calls);
	}

	/** Cross-run gateway MCP calls, newest first, with the same member visibility as run usage. */
	listToolCalls(options: { startedBy?: string; filter?: ToolCallFilter } = {}): ToolCall[] {
		return this.#runInspection.listToolCalls(options);
	}

	/** The newest matching gateway MCP calls for a bounded CSV export. */
	exportToolCalls(
		options: { startedBy?: string; filter?: Omit<ToolCallFilter, "before"> } = {},
	): ToolCall[] {
		return this.#runInspection.exportToolCalls(options);
	}

	getEvaluationDraft(runId: string) {
		return this.#evaluations.getEvaluationDraft(runId);
	}

	getEvaluationSetup(runId: string) {
		return this.#evaluations.getEvaluationSetup(runId);
	}

	getEvaluationDefinition(runId: string) {
		return this.#evaluations.getEvaluationDefinition(runId);
	}

	getEvaluationExpectationSource(runId: string, editRevision: string) {
		return this.#evaluations.getEvaluationExpectationSource(runId, editRevision);
	}

	/**
	 * The server-side target for one read-only outcome check. Its path is for the app's server only;
	 * expectation hashes never leave the registry through this method.
	 */
	getEvaluationOutcomeTarget(runId: string, editRevision: string) {
		return this.#evaluations.getEvaluationOutcomeTarget(runId, editRevision);
	}

	checkEvaluationOutcomeBinding(runId: string, editRevision: string, binding: unknown): boolean {
		return this.#evaluations.checkEvaluationOutcomeBinding(runId, editRevision, binding);
	}

	checkEvaluationOutcome(
		runId: string,
		editRevision: string,
		binding: unknown,
		observedHash: unknown,
	): "pass" | "fail" | "stale" {
		return this.#evaluations.checkEvaluationOutcome(runId, editRevision, binding, observedHash);
	}

	checkEvaluationInstallation(externalId: string, binding: unknown): boolean {
		return this.#evaluations.checkEvaluationInstallation(externalId, binding);
	}

	setEvaluationExpectation(
		runId: string,
		editRevision: string,
		binding: unknown,
		expectation: unknown,
	) {
		return this.#evaluations.setEvaluationExpectation(runId, editRevision, binding, expectation);
	}

	saveEvaluationDraft(runId: string) {
		return this.#evaluations.saveEvaluationDraft(runId);
	}

	startCaseRun(runId: string, member: string, admin: boolean) {
		return this.#evaluations.startCaseRun(runId, member, admin);
	}

	listCaseRuns(runId: string) {
		return this.#evaluations.listCaseRuns(runId);
	}

	getSavedCase(runId: string) {
		return this.#evaluations.getSavedCase(runId);
	}

	setCaseMessage(runId: string, message: string) {
		return this.#evaluations.setCaseMessage(runId, message);
	}

	listCasesNotRun(agentId: string) {
		return this.#evaluations.listCasesNotRun(agentId);
	}

	removeEvaluationDraft(runId: string): void {
		this.#evaluations.removeEvaluationDraft(runId);
	}

	getRunStartingRevision(runId: string) {
		return this.#evaluations.getRunStartingRevision(runId);
	}

	recordRunStartingRevision(runId: string, revision: unknown, runtimePolicy?: unknown): void {
		this.#evaluations.recordRunStartingRevision(runId, revision, runtimePolicy);
	}

	/**
	 * Starts a conversation that replays a run from its model request `step`, for the runtime
	 * to fill with the run's conversation up to there and answer with the agent as it is now. Only
	 * whoever started a run may replay it, since that copies their conversation's words, and an owner
	 * or admin (`admin`) a trigger's run, whose words they read on the run already. A run of an engine
	 * in the sandbox is refused: its session lives in the CLI.
	 */
	replayRun(
		runId: string,
		step: number,
		member: string,
		admin: boolean,
	): { conversationId: string } | ProviderRefusal {
		return this.#runInspection.replayRun(runId, step, member, admin);
	}

	/** The runs that replay a run, oldest first. */
	listReplays(runId: string): TotaledRun[] {
		return this.#runInspection.listReplays(runId);
	}

	/** The runs one run called over its team's edges, in the order it called them. */
	listNestedRuns(runId: string): TotaledRun[] {
		return this.#runInspection.listNestedRuns(runId);
	}

	/**
	 * The runs still going in one of the member's conversations, nested ones included, for the chat
	 * to show who is at work. Null when the conversation is not theirs, or not one a person had.
	 */
	activeRuns(conversationId: string, startedBy: string): Run[] | null {
		return this.#runInspection.activeRuns(conversationId, startedBy);
	}

	/** What runs used since `since`, a time. */
	runUsage(since: number): RunUsage {
		return this.#runInspection.runUsage(since);
	}

	// Triggers, which owners and admins manage. A secret goes in sealed and comes out once, when it
	// is made; deliveries come through the app's gateway, which knows nothing of who sent them.

	/** The workspace's triggers with their latest deliveries; with `target`, one agent's or team's. */
	listTriggers(target?: TriggerTarget): TriggerEntry[] {
		return this.#triggerAdmin.listTriggers(target);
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
		return this.#triggerAdmin.setUpTrackTriage(input, createdBy, setBy, connected);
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
		return this.#triggerAdmin.setUpTrackWork(input, createdBy, setBy, connected);
	}

	/**
	 * Sets up the ready-made pull request reviewer in one write (`./pull-request-review-setup.ts`).
	 * It needs no sealed secret: the trigger is internal and the provider key stays where every agent's does.
	 */
	setUpPullRequestReview(
		input: ReviewSetupPlan,
		createdBy: string,
	): PullRequestReviewSetupMade | TriggerRefusal {
		return this.#triggerAdmin.setUpPullRequestReview(input, createdBy);
	}

	/** Adds a webhook trigger, and hands back its secret, which is not shown again. */
	async createTrigger(
		input: TriggerInput,
		createdBy: string,
		// Internal opt-in. The ordinary web form never supplies a pin.
		mailIngress?: MailIngressPin,
	): Promise<{ trigger: Trigger; secret: string } | TriggerRefusal> {
		return this.#triggerAdmin.createTrigger(input, createdBy, mailIngress);
	}

	/**
	 * Adds a scheduled trigger. It takes no webhooks, so no secret is made, sealed or handed back,
	 * and the sealing key need not be set up.
	 */
	async createScheduledTrigger(
		input: Omit<TriggerInput, "pullRequest">,
		createdBy: string,
	): Promise<{ trigger: Trigger } | TriggerRefusal> {
		return this.#triggerAdmin.createScheduledTrigger(input, createdBy);
	}

	/**
	 * Adds a trigger that starts a review of each pull request the workspace's agents opened. It has
	 * no URL and nothing to sign with, so it has no secret: none is made, sealed or handed back, and
	 * the sealing key need not be set up. Its name, prompt, limits and target are as a webhook's.
	 */
	async createReviewTrigger(
		input: Omit<TriggerInput, "pullRequest">,
		createdBy: string,
	): Promise<{ trigger: Trigger } | TriggerRefusal> {
		return this.#triggerAdmin.createReviewTrigger(input, createdBy);
	}

	/**
	 * Renames, rewords, limits, reschedules, pauses or resumes a trigger. Null when there is no such
	 * trigger.
	 */
	async updateTrigger(triggerId: string, patch: TriggerPatch): Promise<Trigger | null> {
		return this.#triggerAdmin.updateTrigger(triggerId, patch);
	}

	/** Deletes a trigger and its deliveries. Its conversations and runs stay. */
	deleteTrigger(triggerId: string): boolean {
		return this.#triggerAdmin.deleteTrigger(triggerId);
	}

	/**
	 * Gives a trigger a new secret: one made here, or the sender's own, pasted. Deliveries signed
	 * with the old one are refused from then on. Null when there is no such trigger.
	 */
	async replaceTriggerSecret(
		triggerId: string,
		secret?: string,
	): Promise<{ trigger: Trigger; secret: string } | TriggerRefusal | null> {
		return this.#triggerAdmin.replaceTriggerSecret(triggerId, secret);
	}

	/**
	 * Takes a task an MCP client handed an agent (`run_agent` on /mcp): admits it the way
	 * a trigger's delivery is admitted — the agent must allow outside tasks, be runnable, and be
	 * under its limits — and opens the conversation its run begins in. The runtime then begins
	 * the run with `beginOutsideTurn`.
	 */
	admitOutsideTask(input: {
		agent: string;
		requestId: string;
		askedBy: string;
		askedVia: string | null;
		task: string;
	}): OutsideAdmission {
		const parsed = v.safeParse(outsideTask, input);
		if (!parsed.success) return { status: "refused", message: "The task is not valid" };
		return this.#write(() => {
			if (this.workspaceIsDeleted())
				return { status: "refused", message: "This workspace was deleted" };
			return admitOutsideTask(this.#db, parsed.output, Date.now());
		});
	}

	/**
	 * Takes a delivery to a trigger from the app's gateway: checks its signature with the trigger's
	 * secret, records it, and opens the conversation its run begins in, unless it repeats one, the
	 * trigger is paused, or it is over a limit. The runtime then begins the run with
	 * `beginTriggerTurn`.
	 */
	async receiveTrigger(
		triggerId: string,
		headers: TriggerHeaders,
		body: string | Uint8Array,
		runsPage: string | null = null,
		pilot?: ReleasePilotScope,
		gateway?: { origin: string; mode: "ordinary" | "scripted" | "refused" },
	): Promise<TriggerReceipt> {
		const parsed = v.safeParse(triggerDelivery, { triggerId, headers, body });
		if (!parsed.success) return { status: "unauthorized" };
		const delivery = parsed.output;
		const trigger = triggerRow(this.#db, delivery.triggerId);
		// A scheduled trigger starts its own runs, and its URL takes nothing.
		if (!trigger || trigger.schedule !== null || trigger.pullRequest) {
			return { status: "not_found" };
		}
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return { status: "refused", message: sealer.unavailable };
		let secret: string;
		try {
			secret = (await this.#open(sealer, triggerPlace(trigger.id), trigger.sealed)).plaintext;
		} catch {
			return {
				status: "refused",
				message: "The trigger's secret cannot be opened on this server; replace it",
			};
		}
		// Generic triggers retain their text decoding. Mail and the private script verify wire bytes.
		const genericBody =
			trigger.mailIngress !== null
				? null
				: typeof delivery.body === "string"
					? delivery.body
					: new TextDecoder().decode(delivery.body);
		const signedBody =
			this.#scriptedReleaseMode(trigger.id) !== "ordinary" || gateway?.mode === "scripted"
				? delivery.body
				: (genericBody ?? delivery.body);
		if (!(await verifyDelivery(secret, delivery.headers, signedBody, Date.now()))) {
			return { status: "unauthorized" };
		}
		const scope = pilot === undefined ? null : v.safeParse(releasePilotScope, pilot);
		if (scope && !scope.success)
			return { status: "refused", message: "Invalid release pilot scope" };
		const evidence = genericBody === null ? null : await releaseEvidence(genericBody);
		if (scope?.success && (!evidence || scope.output.triggerId !== trigger.id)) {
			return { status: "refused", message: "The event is outside the release pilot" };
		}
		let report: PendingTrackReport | undefined;
		const receipt = this.#write((): TriggerReceipt => {
			if (this.workspaceIsDeleted()) return { status: "not_found" };
			// The trigger as it is now: it, or its secret, may have changed while that was opened.
			const current = triggerRow(this.#db, trigger.id);
			if (!current || current.schedule !== null || current.pullRequest) {
				return { status: "not_found" };
			}
			if (current.sealed !== trigger.sealed) return { status: "unauthorized" };
			const liveScope = this.currentReleaseScope();
			const mode = this.#scriptedReleaseMode(trigger.id, liveScope);
			const enrollment = releaseEnrollment(this.#db, trigger.id);
			// The gateway can restrict admission. Only the Registry can authorize it with its
			// current bindings, the verified signature and the receipt it writes below.
			const scripted =
				mode === "scripted" &&
				gateway?.mode === "scripted" &&
				gateway.origin === AGENTS_STAGING &&
				scope?.success === true &&
				liveScope !== null &&
				sameReleaseScope(scope.output, liveScope) &&
				current.mailIngress === null;
			const stagingFixture =
				evidence !== null &&
				(gateway?.origin === AGENTS_STAGING ||
					releaseStagingConfigured(this.env as ReleaseLinkEnv));
			if (
				mode === "refused" ||
				gateway?.mode === "refused" ||
				(!scripted &&
					(stagingFixture ||
						mode === "scripted" ||
						gateway?.mode === "scripted" ||
						enrollment?.execution?.scripted))
			)
				return { status: "refused", message: "The scripted release configuration is unavailable" };
			if (current.mailIngress !== null) {
				if (genericBody !== null) return { status: "unauthorized" };
				// Check eligibility at the same instant that admission prunes old receipts.
				const now = Date.now();
				const projected = projectMailIngress(delivery.body, current.mailIngress, now);
				if (!projected) return { status: "skipped" };
				const admitted = admitMailDelivery(this.#db, current, projected, now);
				return admitted.status === "start" ? { ...admitted, text: projected.text } : admitted;
			}
			if (genericBody === null) return { status: "unauthorized" };
			if (scope?.success && scope.output.workspaceId !== this.ctx.id.name) {
				return { status: "refused", message: "The release pilot workspace changed" };
			}
			if (enrollment && !scope?.success) {
				return { status: "refused", message: "The release pilot configuration is absent" };
			}
			if (
				scope?.success &&
				enrollment &&
				(enrollment.repository !== scope.output.repository ||
					enrollment.flowRevision !== scope.output.flowRevision)
			) {
				return { status: "refused", message: "The enrolled release flow changed" };
			}
			const now = Date.now();
			if (scope?.success && evidence) {
				return admitRelease(
					this.#db,
					current,
					{ id: delivery.headers.id, body: genericBody },
					scope.output,
					evidence,
					now,
					scripted,
				);
			}
			if (releaseOrdinaryFence(this.#db, delivery.headers.id, evidence)) {
				return { status: "refused", message: "This release already has a receipt" };
			}
			const admitted = admitDelivery(
				this.#db,
				current,
				{ id: delivery.headers.id, body: genericBody },
				now,
				this.standInTurns()
					? undefined
					: {
							runsPage,
							collect: (next) => {
								report = this.#queueTrackReport(next, now);
							},
						},
			);
			if (admitted.status !== "start") return admitted;
			return { ...admitted, text: triggerMessage(current.prompt, genericBody) };
		});
		this.#publishTrackReports(report);
		return receipt;
	}

	#queueTrackReport(report: TrackReport, now: number): PendingTrackReport | undefined {
		if (!this.standInTurns()) return queueTrackReport(this.#db, report, now);
	}

	#publishTrackReports(...reports: (PendingTrackReport | undefined)[]): void {
		const pending = reports.filter((report) => report !== undefined);
		if (pending.length === 0) return;
		this.ctx.waitUntil(
			this.#deliverTrackReports(pending).catch(() => {
				console.error("registry: Track report delivery could not be scheduled");
			}),
		);
	}

	async #deliverTrackReports(pending: PendingTrackReport[]): Promise<void> {
		// Schedule recovery before any network I/O. An evicted sender leaves the same report behind.
		await this.#scheduleAlarm();
		await Promise.all(
			pending.map(async (entry) => {
				const started = Date.now();
				if (moveStateNow(this.ctx.storage, started)) return;
				const retryAfter =
					started >= entry.expiresAt
						? null
						: await this.#sendTrackReport(entry.report).catch(() => 0);
				const finished = Date.now();
				if (!moveStateNow(this.ctx.storage, finished)) {
					this.#write(() => settleTrackReport(this.#db, entry, retryAfter, finished));
				}
			}),
		);
		await this.#scheduleAlarm();
	}

	async #sendTrackReport(report: TrackReport): Promise<number | null> {
		if (this.standInTurns()) return null;
		const { target } = report;
		const destination = reportDestination(this.#db, target);
		if (!destination) return null;
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return 0;
		const place = trackSourceKeyPlace(target.destinationId, target.origin);
		let opened = await this.#open(sealer, place, destination.sealedKey);
		const current = reportDestination(this.#db, target);
		if (!current) return null;
		// Another report may have renewed this destination while we opened its key.
		if (current.sealedKey !== opened.sealed) {
			opened = await this.#open(sealer, place, current.sealedKey);
		}
		if (moveStateNow(this.ctx.storage, Date.now())) return 0;
		const latest = reportDestination(this.#db, target);
		if (!latest) return null;
		if (latest.sealedKey !== opened.sealed) return 0;
		const response = await fetch(`${target.origin}/api/events`, {
			method: "POST",
			headers: { authorization: `Bearer ${opened.plaintext}`, "content-type": "application/json" },
			body: JSON.stringify(trackReportBody(report)),
			redirect: "manual",
			signal: AbortSignal.timeout(5_000),
		});
		// The status decides what happens next, even if the unread body cannot be cancelled.
		await response.body?.cancel().catch(() => {});
		return retryTrackReport(response);
	}

	#canSendReleaseLink(link: PendingReleaseLink): boolean {
		const now = Date.now();
		const workspace = this.ctx.id.name;
		if (!workspace || moveStateNow(this.ctx.storage, now) || this.workspaceIsDeleted())
			return false;
		const current = releaseLinkOf(this.#db, link.releaseKey);
		return (
			!!current &&
			current.attemptId === link.attemptId &&
			current.nextAt !== null &&
			current.nextAt > now &&
			ownsReleaseLink(this.#db, this.#releaseLinkSettings(), workspace, current)
		);
	}

	async #deliverReleaseLinks(links: PendingReleaseLink[]): Promise<void> {
		// An alarm must already be armed for lease expiry if this isolate dies during fetch.
		await this.#scheduleAlarm();
		await Promise.all(
			links.map(async (link) => {
				const key = releaseLinkSecret(this.env as ReleaseLinkEnv, link);
				const outcome =
					key && this.#canSendReleaseLink(link)
						? await sendReleaseLink(link.body, key)
						: { kind: "blocked" as const };
				if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return;
				this.#write(() => {
					settleReleaseLink(
						this.#db,
						link,
						this.#canSendReleaseLink(link) ? outcome : { kind: "blocked" },
						Date.now(),
					);
				});
			}),
		);
	}

	/**
	 * The staging operator's redacted readback. It uses the pinned configuration without opening or
	 * returning its provider token, session ids, messages or cursors.
	 */
	devinWatchdogReadback() {
		const config = devinWatchdogConfigFor(this.env as DevinWatchdogEnv, this.ctx.id.name);
		return config
			? readDevinWatchdogLanes(
					this.#db,
					config,
					devinWatchdogActiveConfigFor(this.env as DevinWatchdogEnv, this.ctx.id.name) !== null,
				)
			: null;
	}

	async #observeDevinWatchdogs(claims: PendingDevinWatchdog[]): Promise<void> {
		// Lease recovery depends on an alarm surviving a fetch or isolate failure.
		await this.#scheduleAlarm();
		const config = devinWatchdogActiveConfigFor(this.env as DevinWatchdogEnv, this.ctx.id.name);
		const token = (this.env as DevinWatchdogEnv).AGENTS_DEVIN_WATCHDOG_TOKEN;
		const bindings = new Map(config?.sessions.map((binding) => [binding.bindingId, binding]));
		const observed: {
			binding: DevinWatchdogBinding;
			observation: DevinWatchdogObservation | null;
			observedAt: number;
			scan: DevinWatchdogScanState | null;
		}[] = [];
		await Promise.all(
			claims.map(async (claim) => {
				const binding = bindings.get(claim.bindingId);
				let outcome: Parameters<typeof settleDevinWatchdog>[2];
				const orgId = config?.orgId;
				if (!binding || !token || !orgId) {
					outcome = { kind: "disabled", error: "watchdog unconfigured" };
				} else {
					try {
						const poll = await observeDevinWorker(
							binding,
							devinWatchdogScanState(claim),
							(row) => readDevinSessionDetails(row, token, orgId),
							(after) => readDevinSessionMessagesPage(binding, token, orgId, after),
						);
						outcome = { kind: "observed", ...poll };
					} catch {
						outcome = { kind: "failure", error: "provider read failed" };
					}
				}
				if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return;
				const settled = this.#write(() =>
					settleDevinWatchdog(this.#db, claim, outcome, Date.now()),
				);
				if (binding && settled) {
					observed.push({
						binding,
						observation: outcome.kind === "observed" ? outcome.observation : null,
						observedAt: Date.now(),
						scan: outcome.kind === "observed" ? (outcome.scan ?? null) : null,
					});
				}
			}),
		);
		try {
			await this.#dispatchDevinWorkers(observed);
		} catch {
			console.error("registry: a Devin dispatch attempt failed");
		}
	}

	/**
	 * The Track admission evidence source: one exact authenticated read per lane through the
	 * approved client, enabled only by the explicit validated hook configuration pinned to
	 * this exact workspace and lane/binding/session triple, with the credential carried by
	 * its own dedicated binding. Anything absent or answered but not positive is unknown,
	 * and the composition's fail-closed pre-pass treats unknown as a stop. The billing
	 * evidence source stays absent by default: without both, nothing dispatches.
	 */
	protected async readDevinDispatcherTrackEvidence(
		lane: DevinDispatcherLane,
		binding: DevinWatchdogBinding,
	): Promise<unknown> {
		return (await this.readDevinDispatcherTrackPositive(lane, binding))?.evidence ?? null;
	}

	/**
	 * The same read keeping the positive outcome whole: the final evidence boundary carries
	 * the strict client's validated re-read pins — workspace, task, revision, generation and
	 * approval — across it rather than dropping them at the hook. The pins are Track protocol
	 * ids, never tokens; they are never logged and never surface in any browser-facing status.
	 */
	protected async readDevinDispatcherTrackPositive(
		lane: DevinDispatcherLane,
		_binding: DevinWatchdogBinding,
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
		const workspaceId = this.ctx.id.name;
		if (!workspaceId) return null;
		const env = this.env as DevinTrackHookEnv;
		return readDevinTrackHookPositive(
			env.AGENTS_DEVIN_TRACK_HOOK,
			workspaceId,
			lane,
			env.AGENTS_DEVIN_TRACK_READ_TOKEN,
		);
	}

	protected async readDevinDispatcherProviderEvidence(
		_lane: DevinDispatcherLane,
		_binding: DevinWatchdogBinding,
	): Promise<unknown> {
		return null;
	}

	async #dispatchDevinWorkers(
		observed: {
			binding: DevinWatchdogBinding;
			observation: DevinWatchdogObservation | null;
			observedAt: number;
			scan: DevinWatchdogScanState | null;
		}[],
	): Promise<void> {
		if (observed.length === 0) return;
		const workspaceId = this.ctx.id.name;
		if (!workspaceId || moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) {
			return;
		}
		const env = this.env as DevinDispatcherEnv;
		const config = devinDispatcherConfigFor(env, workspaceId);
		if (!config) return;
		const watchdogConfig = devinWatchdogActiveConfigFor(this.env as DevinWatchdogEnv, workspaceId);
		const rows = config.lanes.flatMap((lane) => {
			const binding = watchdogConfig?.sessions.find((row) => row.bindingId === lane.bindingId);
			if (!binding) return [];
			const observation = observed.find((row) => row.binding.bindingId === binding.bindingId);
			return [
				{
					binding,
					lane,
					observation: observation?.observation ?? null,
					observedAt: observation?.observedAt ?? Number.NaN,
					scan: observation?.scan ?? null,
				},
			];
		});
		if (!watchdogConfig || rows.length !== config.lanes.length) return;
		const withEvidence = await Promise.all(
			rows.map(async (row) => {
				// One typed Track hook across both phases: the positive read carries the
				// evidence and the complete validated re-read pins of the original
				// authenticated read. Only the evidence half ever enters the ingest or the
				// claim store — the pins stay in memory for the boundary's supersession
				// comparison and are never projected anywhere durable or browser-facing.
				const trackPositive = await this.readDevinDispatcherTrackPositive(row.lane, row.binding);
				return {
					...row,
					trackInput: trackPositive?.evidence ?? null,
					trackPins: trackPositive?.reReadPins ?? null,
					providerInput: await this.readDevinDispatcherProviderEvidence(row.lane, row.binding),
				};
			}),
		);
		if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return;
		const store = new DispatchClaimStore(
			this.ctx.storage,
			devinDispatchEvidenceFreshnessMs(this.env),
		);
		const now = Date.now();
		// Every lane's admission evidence lands before any waiting lane may send, so a
		// revocation or hold observed on a working lane is never raced by another lane's claim.
		// The ingest must succeed for every lane in this very cycle: evidence that is
		// missing, invalid or refused by the durable ordering means the current hold and
		// admission state is unknown for that lane, and unknown fails every claim closed.
		// A refusal because the identical evidence is already durably recorded
		// (`evidence-not-newer`) is the one success case that writes nothing.
		const ingestResults = withEvidence.map((row) =>
			ingestDevinTrackEvidence({
				store,
				workspaceId,
				lane: row.lane,
				trackInput: row.trackInput,
				now,
				freshnessMs: devinDispatchEvidenceFreshnessMs(this.env),
			}),
		);
		const everyLaneIngested = ingestResults.every(
			(result) =>
				result.kind === "ingested" &&
				(result.authorityWritten || result.writeReason === "evidence-not-newer"),
		);
		if (!everyLaneIngested) return;
		if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return;
		const observerCredential = (this.env as DevinWatchdogEnv).AGENTS_DEVIN_WATCHDOG_TOKEN;
		const requiredLanes = config.lanes.map((lane) => ({
			lane: lane.lane,
			bindingId: lane.bindingId,
		}));
		// This tick's pre-pass evidence is the comparison baseline of every candidate's final
		// boundary — every configured lane, sibling and candidate alike. It is never reused as
		// the final evidence itself: the boundary re-reads everything fresh after the episode
		// await, and a missing, refused or changed answer anywhere stops the dispatch.
		const laneTrackBaselines = withEvidence.map((row) => ({
			lane: row.lane.lane,
			bindingId: row.lane.bindingId,
			evidence: row.trackInput,
			reReadPins: row.trackPins,
		}));
		const reverifyFor =
			(row: (typeof withEvidence)[number]) =>
			async (): Promise<DevinWatchdogObservation | null> => {
				if (!observerCredential) return null;
				try {
					// Resume from the watchdog's completed scan: starting at a null
					// cursor would re-read history from the beginning, and sessions
					// with more history than one poll's page budget could never
					// re-verify their current episode at all.
					const poll = await observeDevinWorker(
						row.binding,
						row.scan,
						(session) => readDevinSessionDetails(session, observerCredential, watchdogConfig.orgId),
						(after) =>
							readDevinSessionMessagesPage(
								row.binding,
								observerCredential,
								watchdogConfig.orgId,
								after,
							),
					);
					// A re-verification that no longer sees the episode revokes it
					// durably before returning: without this, the discarded scan
					// would leave the old READY reusable if the session waits again
					// before the next alarm without posting a new one. The write is
					// fenced to the exact current episode — a scan that has already
					// moved to a newer episode is never touched.
					const revoked = poll.scan?.scanRevokedEvidenceId ?? null;
					const attempted = row.observation?.state === "waiting" ? row.observation : null;
					const stillReady =
						attempted !== null &&
						poll.observation.state === "waiting" &&
						poll.observation.episodeKey === attempted.episodeKey;
					// The revocation is a write like any other: the provider
					// re-read above awaited the network, and a move or deletion
					// beginning in that window freezes this workspace, so the
					// same write-permission check the dispatcher writes use
					// guards the mutation.
					if (
						!stillReady &&
						revoked &&
						attempted &&
						!moveStateNow(this.ctx.storage, Date.now()) &&
						!this.workspaceIsDeleted()
					) {
						this.#write(() => {
							const updated = this.#db
								.update(schema.devinWatchdogSessions)
								.set({
									scanHandoffKey: null,
									scanEvidenceId: null,
									scanRevokedEvidenceId: revoked,
								})
								.where(
									and(
										eq(schema.devinWatchdogSessions.bindingId, row.binding.bindingId),
										eq(schema.devinWatchdogSessions.scanEvidenceId, revoked),
									),
								)
								.returning({ bindingId: schema.devinWatchdogSessions.bindingId })
								.get();
							return updated !== undefined;
						});
					}
					return poll.observation;
				} catch {
					return null;
				}
			};

		const waitingRows = withEvidence.filter((row) => row.observation?.state === "waiting");
		// The cheap provider eligibility gate runs before ANY network is spent: a candidate
		// whose billing evidence is missing, malformed, paid, unknown, unconfirmed, stale or
		// missing its token can never dispatch, so it never pays for an episode preparation
		// or a final read at all. The dispatch re-evaluates the same discipline on the
		// final read before claiming; this filter only saves the network.
		// The parsed initial baseline rides along: the survivor check compares the final
		// read's stamp against it, so a regressing provider clock is rejected before the
		// shared Track network is ever spent — not merely inside the dispatch boundary.
		const initialProviderBaseline = new Map<string, number>();
		const preEligibleRows = waitingRows.filter((row) => {
			const parsed = parseDevinProviderEvidenceEligibility(
				row.providerInput,
				now,
				devinDispatchEvidenceFreshnessMs(this.env),
			);
			if (!parsed) return false;
			initialProviderBaseline.set(row.lane.bindingId, parsed.providerEvidenceAt);
			return true;
		});
		// Phase A — the initial episode preparation of every candidate, in parallel. Each one
		// re-polls its provider session exactly once here; no provider read is duplicated.
		const preparations = new Map<string, DevinWatchdogObservation | null>();
		await Promise.all(
			preEligibleRows.map(async (row) => {
				preparations.set(row.lane.bindingId, await reverifyFor(row)());
			}),
		);
		// Candidates already known ineligible — the preparation lost the episode, or the
		// provider evidence is missing — never cost an extra final read: they are skipped
		// here, before any further network is spent on them, and none of the phases below
		// runs at all when no eligible candidate remains.
		const candidateRows = preEligibleRows.filter((row) => {
			const preparation = preparations.get(row.lane.bindingId);
			const attempted = row.observation as DevinWatchdogObservation;
			return (
				preparation !== null &&
				preparation !== undefined &&
				preparation.state === "waiting" &&
				attempted.state === "waiting" &&
				preparation.episodeKey === attempted.episodeKey &&
				row.providerInput !== null &&
				row.providerInput !== undefined
			);
		});
		// Phase B — every eligible candidate's final provider authorization and episode
		// confirmation, in parallel and strictly before the shared Track read. The Track
		// read is the last authorization evidence the tick observes, so a hold appearing
		// while these slower provider reads are still in flight is always seen.
		const finalReads = new Map<
			string,
			{ providerInput: unknown; episode: DevinWatchdogObservation | null }
		>();
		// All-settled at both levels: an early provider rejection must never strand a
		// still-running episode read into the shared Track phase, and the shared read
		// starts only once every started authorization call has settled.
		await Promise.all(
			candidateRows.map(async (row) => {
				const [providerResult, episodeResult] = await Promise.allSettled([
					this.readDevinDispatcherProviderEvidence(row.lane, row.binding),
					reverifyFor(row)(),
				]);
				if (providerResult.status === "fulfilled" && episodeResult.status === "fulfilled") {
					finalReads.set(row.lane.bindingId, {
						providerInput: providerResult.value,
						episode: episodeResult.value,
					});
				}
			}),
		);
		// Phase C — the single shared final read of every lane's admission, once per tick,
		// started only after every candidate's final provider and episode reads have
		// settled. Two simultaneous candidates can never disagree: there is exactly one
		// snapshot, so a sibling hold that appears mid-tick either stops all of them or
		// none — never one while another proceeds from an older positive.
		const survivingRows = candidateRows.filter((row) => {
			const final = finalReads.get(row.lane.bindingId);
			const attempted = row.observation as DevinWatchdogObservation;
			if (
				final?.episode?.state !== "waiting" ||
				attempted.state !== "waiting" ||
				final.episode.episodeKey !== attempted.episodeKey
			) {
				return false;
			}
			const finalProvider = parseDevinProviderEvidenceEligibility(
				final.providerInput,
				Date.now(),
				devinDispatchEvidenceFreshnessMs(this.env),
			);
			if (!finalProvider) return false;
			// Regression against the lane's own initial baseline is a stop before any
			// shared Track read: even a one-millisecond backwards step means the final
			// answer is not a strictly non-regressing continuation of what the pre-pass
			// authorized, and the boundary would deny it anyway — at the cost of the
			// all-lane read this check exists to save.
			const baselineAt = initialProviderBaseline.get(row.lane.bindingId);
			return baselineAt !== undefined && finalProvider.providerEvidenceAt >= baselineAt;
		});
		const sharedTracks =
			survivingRows.length > 0
				? await Promise.all(
						withEvidence.map(async (laneRow) => ({
							lane: laneRow.lane.lane,
							bindingId: laneRow.lane.bindingId,
							positive: await this.readDevinDispatcherTrackPositive(laneRow.lane, laneRow.binding),
						})),
					)
				: null;
		// Phase D — the candidates dispatch in parallel against the one shared snapshot.
		// Every authorization read is already complete: the boundary assembles only what
		// the phases above fetched, so no further authorization I/O happens between the
		// shared read and the synchronous expiry, durable, freeze, ingest and claim
		// checks. There is no callback barrier: sequencing lives here in the composition,
		// so an ineligible candidate never blocks another's reads.
		await Promise.all(
			survivingRows.map((row) =>
				runDevinDispatch({
					store,
					workspaceId,
					orgId: watchdogConfig.orgId,
					expectedSessions: watchdogConfig.sessions,
					lane: row.lane,
					binding: row.binding,
					observation: row.observation as DevinWatchdogObservation,
					observedAt: row.observedAt,
					trackInput: row.trackInput,
					providerInput: row.providerInput,
					senderSetting: env.AGENTS_DEVIN_MESSAGE_SENDER,
					sendToken: env.AGENTS_DEVIN_MESSAGE_SENDER_TOKEN,
					observerCredential,
					requiredLanes,
					reverifyEpisode: async () => finalReads.get(row.lane.bindingId)?.episode ?? null,
					laneTrackBaselines,
					finalEvidenceRecheck: async () => {
						// Pure assembly of what the composition already fetched: the shared
						// all-lane snapshot plus this candidate's own final provider
						// authorization and episode confirmation. No authorization I/O happens
						// in here — any missing piece is unknown, and unknown is a stop, never
						// a fallback to the pre-await copy.
						if (!sharedTracks) return null;
						const final = finalReads.get(row.lane.bindingId);
						if (!final) return null;
						const tracks = [];
						for (const read of sharedTracks) {
							if (!read.positive) return null;
							tracks.push({
								lane: read.lane,
								bindingId: read.bindingId,
								evidence: read.positive.evidence,
								reReadPins: read.positive.reReadPins,
							});
						}
						return { tracks, provider: final.providerInput, episode: final.episode };
					},
					now,
					freshnessMs: devinDispatchEvidenceFreshnessMs(this.env),
					mayWrite: () => !moveStateNow(this.ctx.storage, Date.now()) && !this.workspaceIsDeleted(),
					episodeStillDurable: () => {
						// The episode's ground truth is the durable scan state, read
						// synchronously at the instant of the claim and again of the
						// send: an in-memory observation or re-verification from
						// before a freeze is stale the moment the freeze retires
						// every live episode. Exact evidence and handoff key must
						// still be there, and never as the revoked marker.
						const expectedEvidence = row.scan?.scanEvidenceId ?? null;
						const expectedHandoff = row.scan?.scanHandoffKey ?? null;
						if (!expectedEvidence || !expectedHandoff) return false;
						const durable = this.#db
							.select({
								scanEvidenceId: schema.devinWatchdogSessions.scanEvidenceId,
								scanHandoffKey: schema.devinWatchdogSessions.scanHandoffKey,
								scanRevokedEvidenceId: schema.devinWatchdogSessions.scanRevokedEvidenceId,
							})
							.from(schema.devinWatchdogSessions)
							.where(eq(schema.devinWatchdogSessions.bindingId, row.binding.bindingId))
							.get();
						return (
							durable !== undefined &&
							durable.scanEvidenceId === expectedEvidence &&
							durable.scanHandoffKey === expectedHandoff &&
							durable.scanRevokedEvidenceId !== expectedEvidence
						);
					},
				}),
			),
		);
	}

	// Where the workspace's run traces go over OpenTelemetry.

	/** The settings as pages show them: the headers' names, never their values. */
	getTelemetry(): TelemetrySettings | null {
		return this.#telemetry.get();
	}

	/** Saves where traces go, with the headers sealed, in place of the earlier settings. */
	async setTelemetry(
		input: TelemetryInput,
		setBy: string,
	): Promise<TelemetrySettings | ProviderRefusal> {
		return this.#telemetry.set(input, setBy);
	}

	removeTelemetry(): boolean {
		return this.#telemetry.remove();
	}

	/**
	 * Where to send a run's trace, with the headers opened, for the runtime alone, like `beginTurn`'s
	 * key: no server function may return it to a browser. Null when export is off, or the headers
	 * cannot be opened, which is recorded as the last export's failure.
	 */
	async telemetryTarget(): Promise<TelemetryTarget | null> {
		return this.#telemetry.target();
	}

	/** Keeps how exporting a trace went, for the settings page. */
	recordTelemetryExport(setAt: number, result: TelemetryExportResult): boolean {
		return this.#telemetry.recordExport(setAt, result);
	}

	// Model provider keys, which owners and admins manage. Keys go in and never come out: the
	// pages see a hint, and only the runtime opens them.

	listProviderKeys(): ProviderKey[] {
		return this.#providerKeys.list();
	}

	/** Saves a key, sealed, in place of the provider's earlier one. */
	async saveProviderKey(
		input: ProviderKeyInput,
		addedBy: string,
	): Promise<ProviderKey | ProviderRefusal> {
		return this.#providerKeys.save(input, addedBy);
	}

	removeProviderKey(provider: string): boolean {
		return this.#providerKeys.remove(provider);
	}

	/** The workspace's model-key spending caps, as typed. */
	getModelKeyCaps(): ModelKeyCaps {
		return this.#providerKeys.caps();
	}

	/** Saves the workspace's model-key spending caps, exactly as typed. */
	setModelKeyCaps(input: ModelKeyCapsInput): void {
		this.#providerKeys.setCaps(input);
	}

	/** Tries the provider's key by listing its models, and records how that went. */
	async checkProviderKey(provider: string): Promise<ProviderKey | ProviderRefusal> {
		return this.#providerKeys.check(provider);
	}

	/** The models the provider offers to the workspace's key, to choose an agent's model from. */
	async listModels(provider: string): Promise<ProviderModel[] | ProviderRefusal> {
		return this.#providerKeys.models(provider);
	}

	// Repositories and scans, which the GitHub connection reports.

	/** Reserves the order of a provider read before its network request starts. */
	async reserveInstallationInventory(
		installationId: string,
		connection: string,
	): Promise<string | null> {
		const installation = zodParse(id, installationId);
		const token = zodParse(textAtMost(100), connection);
		while (this.#evidenceDisconnecting.get(installation)) {
			await this.#evidenceDisconnecting.get(installation)?.promise;
		}
		return this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
			if (this.workspaceIsDeleted()) throw new Error("This workspace was deleted");
			const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
				`check-evidence-connection:${installation}`,
			);
			if (this.ctx.storage.kv.get(`check-evidence-retired:${installation}:${token}`)) return null;
			if (scope && !scope.removed && scope.token !== token) return null;
			if (scope?.token === token && scope.removed) return null;
			const generation = crypto.randomUUID();
			this.ctx.storage.kv.put(`check-evidence-inventory:${installation}`, { token, generation });
			return generation;
		});
	}

	syncRepositories(inputs: RepositoryInput[]): string[] {
		const data = zodParse(repositoryInputs, inputs);
		return this.#write(() =>
			syncRepositories(this.#db, data, Date.now(), (externalId) =>
				this.#advanceRepositoryEvidenceEpoch(externalId),
			),
		);
	}

	/** Also queues a scan of the repositories that need one. */
	async reconcileInstallation(
		installationId: string,
		inputs: RepositoryInput[],
		connection?: string,
		generation?: string,
	): Promise<string[]> {
		const installation = zodParse(id, installationId);
		const token = connection === undefined ? undefined : zodParse(textAtMost(100), connection);
		const request = generation === undefined ? undefined : zodParse(requestId, generation);
		const data = zodParse(installationRepositories(installation), inputs);
		if (this.#evidenceDisconnecting.has(installation)) return [];
		const scopeKey = `check-evidence-connection:${installation}`;
		const retiredKey = token && `check-evidence-retired:${installation}:${token}`;
		const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(scopeKey);
		if (token && scope && scope.token !== token && !scope.removed) return [];
		if (token && scope?.token === token && scope.removed) return [];
		if (retiredKey && this.ctx.storage.kv.get(retiredKey)) return [];
		const result = this.#write((): string[] | null => {
			if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
			if (this.workspaceIsDeleted()) throw new Error("This workspace was deleted");
			if (this.#evidenceDisconnecting.has(installation)) return null;
			const currentScope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(scopeKey);
			if (token && currentScope && currentScope.token !== token && !currentScope.removed)
				return null;
			if (token && currentScope?.token === token && currentScope.removed) return null;
			if (retiredKey && this.ctx.storage.kv.get(retiredKey)) return null;
			if (request) {
				const latest = this.ctx.storage.kv.get<{ token: string; generation: string }>(
					`check-evidence-inventory:${installation}`,
				);
				if (latest?.token !== token || latest?.generation !== request) return null;
			}
			const live = this.#db
				.select({ externalId: schema.repositories.externalId })
				.from(schema.repositories)
				.where(
					and(
						eq(schema.repositories.installationId, installation),
						eq(schema.repositories.provider, "github"),
						isNull(schema.repositories.removedAt),
					),
				)
				.all();
			const liveBefore = new Set(live.map((repository) => repository.externalId));
			const kept = new Set(data.map((repository) => repository.externalId));
			for (const repository of live) {
				if (!kept.has(repository.externalId))
					this.#advanceRepositoryEvidenceEpoch(repository.externalId);
			}
			if (token) this.ctx.storage.kv.put(scopeKey, { token, removed: false });
			// A row can move directly between installations before the old inventory sees its
			// departure. Its evidence must stay stale if the row later returns to the old one.
			const now = Date.now();
			const ids = reconcileInstallation(this.#db, installation, data, now, (externalId) =>
				this.#advanceRepositoryEvidenceEpoch(externalId),
			);
			// Synchronizing a repository back after disconnected time must not trust a lifecycle
			// fence recorded before the gap. Queue its provider reconciliation atomically with the
			// inventory that made the repository live again.
			for (const [index, input] of data.entries()) {
				const repositoryId = input.provider === "github" ? ids[index] : undefined;
				if (!repositoryId || liveBefore.has(input.externalId)) continue;
				const numbers = new Set<number>();
				const prefix = `pull-request-lifecycle:${repositoryId}:`;
				for (const [key] of this.ctx.storage.kv.list({ prefix })) {
					const number = Number(key.slice(prefix.length));
					if (Number.isSafeInteger(number) && number > 0) numbers.add(number);
				}
				const queuedPrefix = `${PULL_REQUEST_RECONCILIATION_PREFIX}${installation}:${input.externalId}:`;
				for (const [key] of this.ctx.storage.kv.list({ prefix: queuedPrefix })) {
					const number = Number(key.slice(queuedPrefix.length));
					if (Number.isSafeInteger(number) && number > 0) numbers.add(number);
				}
				for (const number of numbers) {
					const lifecycle = v.safeParse(
						pullRequestLifecycle,
						this.ctx.storage.kv.get(pullRequestLifecycleKey(repositoryId, number)),
					);
					const reconcileKey = pullRequestReconciliationKey(installation, input.externalId, number);
					const alreadyQueued = this.ctx.storage.kv.get(reconcileKey) !== undefined;
					// A repository that stayed live needs no new work. When it returns after a gap,
					// only an unresolved job or an unmerged closed fence is uncertain enough to read.
					if (!alreadyQueued && (!lifecycle.success || lifecycle.output.state !== "closed"))
						continue;
					if (this.ctx.storage.kv.get(mergedEvidenceKey(repositoryId, number)) === true) continue;
					this.#writePullRequestReconciliation(reconcileKey, {
						installationId: installation,
						externalId: input.externalId,
						number,
						attempts: 0,
						nextAt: now,
						version: crypto.randomUUID(),
						...(token
							? {
									connection: token,
									lifetime: this.#evidenceLifetime(installation, input.externalId),
								}
							: {}),
					});
				}
			}
			if (request) this.ctx.storage.kv.delete(`check-evidence-inventory:${installation}`);
			return ids;
		});
		if (result === null) return [];
		for (const [, work] of this.#evidenceStatus.statusWork()) {
			if (work.installationId !== installation) continue;
			const repositoryId = this.#liveRepositoryOf("github", work.externalId);
			const repository = repositoryId
				? this.#db
						.select()
						.from(schema.repositories)
						.where(eq(schema.repositories.id, repositoryId))
						.get()
				: undefined;
			if (
				repository?.id === work.repositoryId &&
				repository.installationId === installation &&
				(work.lifetime ?? "") === this.#evidenceLifetime(installation, work.externalId) &&
				(work.owner !== repository.owner || work.name !== repository.name)
			)
				this.#evidenceStatus.queue(work.externalId, work.head, undefined, { refresh: true });
		}
		await this.#scheduleAlarm();
		return result;
	}

	async removeInstallation(installationId: string, connection?: string): Promise<void> {
		const installation = zodParse(id, installationId);
		const token = connection === undefined ? undefined : zodParse(textAtMost(100), connection);
		if (token) {
			const stale = this.#write(() => {
				if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
				if (this.workspaceIsDeleted()) throw new Error("This workspace was deleted");
				const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
					`check-evidence-connection:${installation}`,
				);
				if (!scope || (scope.token === token && !scope.removed)) return false;
				this.ctx.storage.kv.put(`check-evidence-retired:${installation}:${token}`, true);
				return true;
			});
			if (stale) return;
		}
		const active = this.#evidenceDisconnecting.get(installation);
		if (active) {
			await active.promise;
			if (active.token === token) return;
			return this.removeInstallation(installation, token);
		}
		const promise = Promise.resolve().then(() => this.#removeInstallationOnce(installation, token));
		this.#evidenceDisconnecting.set(installation, { token, promise });
		try {
			await promise;
		} finally {
			if (this.#evidenceDisconnecting.get(installation)?.promise === promise)
				this.#evidenceDisconnecting.delete(installation);
		}
	}

	async #removeInstallationOnce(installation: string, token?: string): Promise<void> {
		await Promise.allSettled([...(this.#evidenceStatusPosts.get(installation) ?? [])]);
		this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
			if (this.workspaceIsDeleted()) throw new Error("This workspace was deleted");
			const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
				`check-evidence-connection:${installation}`,
			);
			if (token) this.ctx.storage.kv.put(`check-evidence-retired:${installation}:${token}`, true);
			if (token && scope && (scope.token !== token || scope.removed)) return;
			removeInstallation(this.#db, installation, Date.now());
			for (const [key, work] of this.#pullRequestReconciliations()) {
				if (work.installationId === installation) this.#deletePullRequestReconciliation(key);
			}
			this.ctx.storage.kv.put(`check-evidence-installation:${installation}`, crypto.randomUUID());
			if (token)
				this.ctx.storage.kv.put(`check-evidence-connection:${installation}`, {
					token,
					removed: true,
				});
		});
	}

	// GitLab connections: a token an owner or admin pastes, kept sealed.

	gitlabConnections(): GitLabConnection[] {
		return this.#gitlab.connections();
	}

	/**
	 * Connects a GitLab: the token is tried, and its projects become repositories, queued for a
	 * scan. Returns the secret token for the push webhook, which is shown this once.
	 */
	gitlabConnect(
		input: GitLabConnectionInput,
		by: string,
	): Promise<{ connection: GitLabConnection; webhookSecret: string } | ProviderRefusal> {
		return this.#gitlab.connect(input, by);
	}

	/** Lists the connection's projects again: new ones are scanned, gone ones removed. */
	gitlabSync(connectionId: string): Promise<GitLabConnection | ProviderRefusal> {
		return this.#gitlab.sync(connectionId);
	}

	/** A new secret token for the push webhook, shown this once; the old one stops working. */
	gitlabNewWebhookSecret(connectionId: string): Promise<string | ProviderRefusal> {
		return this.#gitlab.newWebhookSecret(connectionId);
	}

	/** Forgets the token. Its repositories are removed; what scans found stays for their return. */
	gitlabDisconnect(connectionId: string): boolean {
		return this.#gitlab.disconnect(connectionId);
	}

	/**
	 * A delivery from GitLab's push webhook. The secret token must match before anything is read;
	 * a push to a project's default branch then queues its scan. "unknown" and "unauthorized"
	 * answer the same to the sender.
	 */
	gitlabDelivery(
		connectionId: string,
		secretToken: string,
		event: unknown,
	): Promise<"unknown" | "unauthorized" | "ignored" | "queued"> {
		return this.#gitlab.delivery(connectionId, secretToken, event);
	}

	/**
	 * Queues a scan of each repository. A forced one reads the repository even if nothing was
	 * pushed since the last scan. Returns how many are live and queued.
	 */
	async requestScans(repositoryIds: string[], force = false): Promise<number> {
		return this.#scans.requestScans(repositoryIds, force);
	}

	/**
	 * Queues a scan of the repository with this provider id, as a push to its default branch
	 * asks. False when the registry has no live repository by that id.
	 */
	async requestScanOf(provider: string, externalId: string): Promise<boolean> {
		return this.#scans.requestScanOf(provider, externalId);
	}

	/** Whether a provider observation still belongs to the connection lifetime that admitted it. */
	#pullRequestConnectionCurrent(
		installationId: string,
		externalId: string,
		connection: string,
		lifetime: string,
	): boolean {
		if (this.ctx.storage.kv.get(`check-evidence-retired:${installationId}:${connection}`))
			return false;
		const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
			`check-evidence-connection:${installationId}`,
		);
		if (!scope || scope.removed || scope.token !== connection) return false;
		return this.#evidenceLifetime(installationId, externalId) === lifetime;
	}

	/** Serializes admission of a provider read for one pull request lifecycle. */
	async beginPullRequestObservation(
		provider: string,
		externalId: string,
		pullNumber: number,
		connection?: string,
	): Promise<number | null> {
		const repository = this.#liveRepositoryOf(provider, externalId);
		if (!repository) return null;
		const repositoryRow = this.#db
			.select({ installationId: schema.repositories.installationId })
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repository))
			.get();
		const number = zodParse(positiveWhole, pullNumber);
		const token = connection === undefined ? undefined : zodParse(registryKey, connection);
		const admitted = this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
			const key = pullRequestObservationVersionKey(repository, number);
			const previous = v.safeParse(pullRequestObservation, this.ctx.storage.kv.get(key));
			const legacy = this.ctx.storage.kv.get<number>(key);
			const version =
				(previous.success ? previous.output.version : typeof legacy === "number" ? legacy : 0) + 1;
			const observation: PullRequestObservation = { repository, number, version };
			let work: PullRequestReconciliation | null = null;
			if (token !== undefined) {
				const installationId = repositoryRow?.installationId;
				if (!installationId) return null;
				const lifetime = this.#evidenceLifetime(installationId, externalId);
				if (!this.#pullRequestConnectionCurrent(installationId, externalId, token, lifetime))
					return null;
				Object.assign(observation, {
					installationId,
					externalId,
					connection: token,
					lifetime,
				});
				work = {
					installationId,
					externalId,
					number,
					attempts: 0,
					nextAt: Date.now() + PULL_REQUEST_OBSERVATION_GRACE_MS,
					version: crypto.randomUUID(),
					connection: token,
					lifetime,
					observationVersion: version,
				};
			}
			this.ctx.storage.kv.put(key, observation);
			if (work) {
				this.#writePullRequestReconciliation(
					pullRequestReconciliationKey(work.installationId, work.externalId, work.number),
					work,
				);
			}
			return version;
		});
		if (admitted !== null && token !== undefined) await this.#scheduleAlarm();
		return admitted;
	}

	/** Queues a durable provider read for a lifecycle event whose ordering is not yet proved. */
	async enqueuePullRequestReconciliation(
		provider: string,
		externalId: string,
		installationId: string,
		pullNumber: number,
		connection?: string,
		observationVersion?: number,
	): Promise<boolean> {
		if (provider !== "github") return false;
		const installation = zodParse(id, installationId);
		const external = zodParse(externalRepositoryId, externalId);
		const number = zodParse(positiveWhole, pullNumber);
		const scopedObservation =
			observationVersion === undefined ? undefined : zodParse(positiveWhole, observationVersion);
		const scopedConnection =
			connection === undefined ? undefined : zodParse(registryKey, connection);
		const queued = this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
			const key = pullRequestReconciliationKey(installation, external, number);
			const previous = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
			if (
				scopedObservation !== undefined &&
				(!previous.success ||
					previous.output.observationVersion !== scopedObservation ||
					previous.output.connection !== scopedConnection)
			)
				return false;
			const work: PullRequestReconciliation = previous.success
				? {
						...previous.output,
						attempts: 0,
						nextAt: Date.now(),
						version: crypto.randomUUID(),
					}
				: {
						installationId: installation,
						externalId: external,
						number,
						attempts: 0,
						nextAt: Date.now(),
						version: crypto.randomUUID(),
					};
			delete work.suspendedAt;
			this.#writePullRequestReconciliation(key, work);
			return true;
		});
		if (!queued) return false;
		await this.#scheduleAlarm();
		return true;
	}

	#pullRequestReconciliations() {
		return this.ctx.storage.kv.list<PullRequestReconciliation>({
			prefix: PULL_REQUEST_RECONCILIATION_PREFIX,
		});
	}

	#writePullRequestReconciliation(key: string, work: PullRequestReconciliation): void {
		const previous = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
		if (previous.success) {
			this.ctx.storage.kv.delete(
				pullRequestReconciliationDueKey(
					previous.output.nextAt,
					previous.output.installationId,
					previous.output.externalId,
					previous.output.number,
				),
			);
		}
		this.ctx.storage.kv.put(key, work);
		if (work.suspendedAt === undefined) {
			this.ctx.storage.kv.put(
				pullRequestReconciliationDueKey(
					work.nextAt,
					work.installationId,
					work.externalId,
					work.number,
				),
				key,
			);
		}
	}

	#deletePullRequestReconciliation(key: string): void {
		const current = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
		if (current.success) {
			this.ctx.storage.kv.delete(
				pullRequestReconciliationDueKey(
					current.output.nextAt,
					current.output.installationId,
					current.output.externalId,
					current.output.number,
				),
			);
		}
		this.ctx.storage.kv.delete(key);
	}

	async #flushPullRequestReconciliations(now: number): Promise<void> {
		const due: [string, PullRequestReconciliation][] = [];
		for (const [indexKey, key] of [
			...this.ctx.storage.kv.list<string>({
				prefix: PULL_REQUEST_RECONCILIATION_DUE_PREFIX,
				limit: PULL_REQUEST_RECONCILIATION_INDEX_SCAN,
			}),
		]) {
			const work = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
			const at = pullRequestReconciliationDueAt(indexKey);
			if (!work.success || at === null || work.output.nextAt !== at) {
				this.ctx.storage.kv.delete(indexKey);
				continue;
			}
			if (work.output.nextAt > now) break;
			due.push([key, work.output]);
			if (due.length === PULL_REQUEST_RECONCILIATIONS_PER_ALARM) break;
		}
		for (const [key, work] of due) {
			try {
				await this.#flushPullRequestReconciliation(key, work, now);
			} catch (error) {
				console.error("A pull request lifecycle was not reconciled", error);
			}
		}
	}

	/** Reserves this alarm's provider read, retiring jobs whose connection lifetime is gone. */
	#reservePullRequestReconciliationObservation(
		key: string,
		work: PullRequestReconciliation,
		repositoryId: string,
	): number | null {
		return this.#write(() => {
			const latest = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
			if (!latest.success || latest.output.version !== work.version) return null;
			if (work.connection !== undefined && work.lifetime !== undefined) {
				if (
					!this.#pullRequestConnectionCurrent(
						work.installationId,
						work.externalId,
						work.connection,
						work.lifetime,
					)
				) {
					this.#deletePullRequestReconciliation(key);
					return null;
				}
			}
			const versionKey = pullRequestObservationVersionKey(repositoryId, work.number);
			const previous = v.safeParse(pullRequestObservation, this.ctx.storage.kv.get(versionKey));
			const legacy = this.ctx.storage.kv.get<number>(versionKey);
			const version =
				(previous.success ? previous.output.version : typeof legacy === "number" ? legacy : 0) + 1;
			this.ctx.storage.kv.put(versionKey, {
				repository: repositoryId,
				number: work.number,
				version,
				installationId: work.installationId,
				externalId: work.externalId,
				...(work.connection ? { connection: work.connection } : {}),
				...(work.lifetime !== undefined ? { lifetime: work.lifetime } : {}),
			} satisfies PullRequestObservation);
			this.#writePullRequestReconciliation(key, { ...work, observationVersion: version });
			return version;
		});
	}

	async #flushPullRequestReconciliation(
		key: string,
		work: PullRequestReconciliation,
		now: number,
	): Promise<void> {
		const retry = () => {
			const current = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
			if (!current.success || current.output.version !== work.version) return;
			// Ambiguous lifecycle order is retried durably, but a permanently unreachable route is
			// bounded; reconnection or a fresh signed event can admit a new scoped row.
			if (work.attempts + 1 >= PULL_REQUEST_RECONCILIATION_ATTEMPTS) {
				// Provider retries stop here, but the unresolved lifecycle fact must not be forgotten:
				// a fresh signed event or reconnect can resume this same scoped uncertainty.
				this.#writePullRequestReconciliation(key, {
					...current.output,
					attempts: work.attempts + 1,
					nextAt: now,
					suspendedAt: now,
				});
				return;
			}
			this.#writePullRequestReconciliation(key, {
				...current.output,
				attempts: work.attempts + 1,
				nextAt: now + pullRequestReconciliationDelay(work.attempts),
			});
		};
		const repositoryId = this.#liveRepositoryOf("github", work.externalId);
		const repository = repositoryId
			? this.#db
					.select()
					.from(schema.repositories)
					.where(eq(schema.repositories.id, repositoryId))
					.get()
			: undefined;
		const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = this.env as SourceEnv;
		if (
			!repository?.installationId ||
			repository.installationId !== work.installationId ||
			!appId ||
			!privateKey
		) {
			retry();
			return;
		}
		const observation = this.#reservePullRequestReconciliationObservation(key, work, repository.id);
		if (observation === null) return;
		let current: Awaited<ReturnType<typeof pullRequest>> = null;
		try {
			const app = sharedApp({ appId, privateKey });
			const token = await app.repositoryToken(repository.installationId, work.externalId, {
				pull_requests: "read",
			});
			current = await pullRequest(
				token,
				{ owner: repository.owner, name: repository.name },
				work.number,
			);
		} catch {
			current = null;
		}
		if (!current || current.updatedAt === undefined) {
			retry();
			return;
		}
		await this.recordPullRequest(
			"github",
			work.externalId,
			work.number,
			current.state,
			current.updatedAt,
			observation,
		);
		const latest = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
		if (
			latest.success &&
			latest.output.version === work.version &&
			latest.output.observationVersion === observation
		)
			retry();
	}

	/**
	 * Follows the state of a pull request in the repository with this provider id, as a
	 * `pull_request` webhook reports it. False when it is not one that applies a setup.
	 */
	async recordPullRequest(
		provider: string,
		externalId: string,
		pullNumber: number,
		state: string,
		observedAt: number,
		observationVersion?: number,
	): Promise<boolean> {
		const repository = this.#liveRepositoryOf(provider, externalId);
		if (!repository) return false;
		const repositoryRow = this.#db
			.select({ installationId: schema.repositories.installationId })
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repository))
			.get();
		const number = zodParse(positiveWhole, pullNumber);
		const to = zodParse(applicationState, state);
		const observed = zodParse(positiveWhole, observedAt);
		const admittedVersion =
			observationVersion === undefined
				? undefined
				: zodParse(evidencePullNumber, observationVersion);
		const known = this.#write(() => {
			const now = Date.now();
			if (moveStateNow(this.ctx.storage, now)) throw new Error(MOVING_MESSAGE);
			const lifecycleKey = pullRequestLifecycleKey(repository, number);
			const versionKey = pullRequestObservationVersionKey(repository, number);
			let version = admittedVersion;
			let admitted: PullRequestObservation | null = null;
			let reconciliationKey: string | null = null;
			if (version !== undefined) {
				const parsedAdmission = v.safeParse(
					pullRequestObservation,
					this.ctx.storage.kv.get(versionKey),
				);
				if (
					!parsedAdmission.success ||
					parsedAdmission.output.repository !== repository ||
					parsedAdmission.output.number !== number ||
					parsedAdmission.output.version !== version
				) {
					return false;
				}
				admitted = parsedAdmission.output;
				if (admitted.connection !== undefined) {
					const installationId = admitted.installationId;
					const observedExternal = admitted.externalId;
					const lifetime = admitted.lifetime;
					if (
						!installationId ||
						!observedExternal ||
						lifetime === undefined ||
						observedExternal !== externalId ||
						repositoryRow?.installationId !== installationId
					) {
						return false;
					}
					reconciliationKey = pullRequestReconciliationKey(installationId, externalId, number);
					const work = v.safeParse(
						pullRequestReconciliation,
						this.ctx.storage.kv.get(reconciliationKey),
					);
					if (
						!work.success ||
						work.output.observationVersion !== version ||
						work.output.connection !== admitted.connection ||
						work.output.lifetime !== lifetime
					) {
						return false;
					}
					if (
						!this.#pullRequestConnectionCurrent(
							installationId,
							externalId,
							admitted.connection,
							lifetime,
						)
					) {
						this.#deletePullRequestReconciliation(reconciliationKey);
						return false;
					}
				}
			} else {
				const parsedAdmission = v.safeParse(
					pullRequestObservation,
					this.ctx.storage.kv.get(versionKey),
				);
				const legacy = this.ctx.storage.kv.get<number>(versionKey);
				version =
					(parsedAdmission.success
						? parsedAdmission.output.version
						: typeof legacy === "number"
							? legacy
							: 0) + 1;
				this.ctx.storage.kv.put(versionKey, { repository, number, version });
			}
			const current = v.safeParse(pullRequestLifecycle, this.ctx.storage.kv.get(lifecycleKey));
			const lifecycle = orderedLifecycle(current.success ? current.output : null, {
				repository,
				number,
				state: to,
				observedAt: observed,
				observationVersion: version,
			});
			this.ctx.storage.kv.put(lifecycleKey, lifecycle);
			const effective = lifecycle.state;
			const retentionKey = evidenceRetentionKey(repository, number);
			if (effective === "merged") {
				// Only a merge retires the evidence at once: a closed pull request can reopen, and its
				// head is then current again with no event to rebuild what a plain close would drop.
				const retention = this.#pullRequestEvidenceRetention(repository, number);
				this.ctx.storage.kv.put(mergedEvidenceKey(repository, number), true);
				this.ctx.storage.kv.delete(retentionKey);
				if (retention)
					this.ctx.storage.kv.delete(
						evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
					);
				for (const stale of evidenceKeys(this.ctx.storage, repository, number))
					this.ctx.storage.kv.delete(stale);
			} else if (effective === "closed") {
				if (this.ctx.storage.kv.get(mergedEvidenceKey(repository, number)) === true) {
					const retention = this.#pullRequestEvidenceRetention(repository, number);
					this.ctx.storage.kv.delete(retentionKey);
					if (retention)
						this.ctx.storage.kv.delete(
							evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
						);
				} else if (!this.#pullRequestEvidenceRetention(repository, number)) {
					const retention = {
						repository,
						number,
						expiresAt: now + UNMERGED_CLOSE_EVIDENCE_RETENTION_MS,
					};
					this.ctx.storage.kv.put(retentionKey, retention);
					this.ctx.storage.kv.put(
						evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
						retentionKey,
					);
				}
			} else if (effective === "open") {
				// A provider-ordered open lifts an unexpired close retention at once. After expiry the
				// old evidence is still deleted first; only when that bounded deletion has finished does
				// the open lift the fence, so a reopen never resurrects evidence whose retention lapsed.
				const retention = this.#pullRequestEvidenceRetention(repository, number);
				if (!retention || retention.expiresAt > now || retention.sweptAt !== undefined) {
					this.ctx.storage.kv.delete(retentionKey);
					if (retention) {
						this.ctx.storage.kv.delete(
							evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
						);
					}
				} else {
					this.#expirePullRequestEvidenceRetention(repository, number, now);
				}
			}
			if (
				admitted?.connection !== undefined &&
				reconciliationKey &&
				lifecycle.observationVersion === version &&
				lifecycle.state === to &&
				lifecycle.observedAt === observed
			) {
				const work = v.safeParse(
					pullRequestReconciliation,
					this.ctx.storage.kv.get(reconciliationKey),
				);
				if (work.success && work.output.observationVersion === version)
					this.#deletePullRequestReconciliation(reconciliationKey);
			}
			return recordPullRequest(this.#db, repository, number, effective, now);
		});
		// A merge queues a scan of the repository, for drift.
		await this.#scheduleAlarm();
		return known;
	}

	/**
	 * Records the normalized receipt of a signed pull_request_review delivery for a repository
	 * of this workspace. Extraction evidence only: it admits and starts nothing. False when the
	 * repository is not the workspace's own, or the exact delivery is already recorded.
	 */
	/**
	 * Records the immutable intake evidence of a signed review delivery: the workspace's own
	 * repository, the installation connection lifetime and the signed submission time, once.
	 * A binding that no longer matches the current connection lifetime, a repository the
	 * connection no longer reaches, a move or a deletion is refused; earlier rows are never
	 * updated, and what they do not know stays unknown. Extraction evidence only: it admits
	 * and starts nothing.
	 */
	async recordPullRequestReview(
		provider: string,
		externalId: string,
		installationId: string,
		pullNumber: number,
		reviewCommit: string,
		reviewId: string,
		reviewerId: string,
		connection: string,
		submittedAt: number | null,
	): Promise<boolean> {
		const installation = zodParse(registryKey, installationId);
		const external = zodParse(registryKey, externalId);
		const which = zodParse(repositoryProvider, provider);
		const number = zodParse(positiveWhole, pullNumber);
		const commit = zodParse(reviewedCommit, reviewCommit);
		// No canonical id, no receipt: refuse before insertion rather than throw downstream.
		const review = v.safeParse(canonicalGitHubId, reviewId);
		const reviewer = v.safeParse(canonicalGitHubId, reviewerId);
		if (!review.success || !reviewer.success) return false;
		const token = zodParse(registryKey, connection);
		const submitted = zodParse(v.nullable(reviewTimestamp), submittedAt);
		return this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return false;
			const repository = this.#db
				.select({ id: schema.repositories.id })
				.from(schema.repositories)
				.where(
					and(
						eq(schema.repositories.provider, which),
						eq(schema.repositories.externalId, external),
						eq(schema.repositories.installationId, installation),
						isNull(schema.repositories.removedAt),
					),
				)
				.get()?.id;
			if (!repository) return false;
			// A stale binding is refused outright: a retired token, a removed one, a live scope
			// held by a newer token, or the wait of a removal that has not recorded its retirement
			// yet. What the registry simply cannot confirm — no scope yet, or only another token's
			// removal — is still recorded for the deduplication it is, but its provenance stays
			// unknown rather than trusted from the caller.
			if (this.ctx.storage.kv.get(`check-evidence-retired:${installation}:${token}`)) return false;
			if (this.#evidenceDisconnecting.has(installation)) return false;
			const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
				`check-evidence-connection:${installation}`,
			);
			if (scope && !scope.removed && scope.token !== token) return false;
			if (scope?.token === token && scope.removed) return false;
			const confirmed = scope !== undefined && !scope.removed && scope.token === token;
			return recordReviewReceipt(this.#db, {
				id: crypto.randomUUID(),
				provider,
				repositoryExternalId: external,
				pullNumber: number,
				reviewCommit: commit,
				reviewId: review.output,
				reviewerId: reviewer.output,
				now: Date.now(),
				installationConnection: confirmed ? token : null,
				repositoryId: confirmed ? repository : null,
				submittedAt: submitted,
				evidenceEpoch: confirmed ? this.#evidenceLifetime(installation, external) : null,
			});
		});
	}

	/** A repository's connection and opt-in, for an admin's change to be made against. */
	checkContinuationRepository(repositoryId: string): CheckContinuationRepository | null {
		const binding = this.#connectedGitHubRepository(zodParse(id, repositoryId));
		if (!binding) return null;
		const stored = checkOptIn(this.#db, binding.repositoryId);
		return {
			...binding,
			optInRevision: stored?.revision ?? null,
			settings: stored
				? {
						// An opt-in made for an earlier connection is off.
						enabled:
							stored.enabled &&
							stored.registryId === this.ctx.id.toString() &&
							sameReviewContinuationBinding({ ...stored }, binding),
						checks: stored.checks,
						maxTurnsPerPr: stored.maxTurnsPerPr,
					}
				: null,
		};
	}

	/**
	 * An admin's opt-in for one repository, only against the connection and revision they read;
	 * the repository's `owner/name`, or null when either moved on. Every change makes a new
	 * revision, so receipts queued under an older one end unused.
	 */
	setCheckContinuation(
		observed: Omit<CheckContinuationRepository, "settings">,
		settings: CheckContinuationSettings,
		by: string,
	): string | null {
		const { enabled, checks, maxTurnsPerPr } = zodParse(checkContinuationSettings, settings);
		const actor = zodParse(id, by);
		return this.#write(() => {
			const live = this.#connectedGitHubRepository(zodParse(id, observed.repositoryId));
			if (!live || !sameReviewContinuationBinding(live, observed)) return null;
			const current = checkOptIn(this.#db, live.repositoryId);
			if ((current?.revision ?? null) !== observed.optInRevision) return null;
			const row = {
				...live,
				registryId: this.ctx.id.toString(),
				enabled,
				checks,
				maxTurnsPerPr,
				revision: crypto.randomUUID(),
				setBy: actor,
				setAt: Date.now(),
			};
			this.#db
				.insert(schema.checkContinuationOptIns)
				.values(row)
				.onConflictDoUpdate({ target: schema.checkContinuationOptIns.repositoryId, set: row })
				.run();
			const repository = this.#db
				.select({ owner: schema.repositories.owner, name: schema.repositories.name })
				.from(schema.repositories)
				.where(eq(schema.repositories.id, live.repositoryId))
				.get();
			return repository ? `${repository.owner}/${repository.name}` : null;
		});
	}

	/** Intake of a signed, failed check suite: a queue write, judged by the alarm. */
	async recordCheckSuite(delivery: CheckSuiteDelivery): Promise<boolean> {
		const recorded = this.#checkContinuations.record({
			externalId: zodParse(registryKey, delivery.externalId),
			installationId: zodParse(registryKey, delivery.installationId),
			connection: zodParse(registryKey, delivery.connection),
			checkSuiteId: zodParse(canonicalGitHubId, delivery.checkSuiteId),
			headSha: zodParse(reviewedCommit, delivery.headSha),
			deliveryId: zodParse(v.nullable(registryKey), delivery.deliveryId),
		});
		if (recorded) await this.#scheduleAlarm();
		return recorded;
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

	/**
	 * Has the runtime take a failed check's turn. It is not this package's to reach, so here it
	 * cannot: the app's `RegistryDO` does (`apps/web/src/server/registry-do.ts`).
	 */
	protected async startCheckTurn(_turn: {
		conversationId: string;
		receiptId: string;
		attemptId: string;
		text: string;
	}): Promise<TriggerTurnOutcome> {
		throw new Error("This server cannot start conversations");
	}

	/** What became of the failed check suites; the app has no page for it yet. */
	listCheckReceipts(): CheckReceipt[] {
		return listCheckReceipts(this.#db);
	}

	/** A repository binding the owner action can compare with D1 before submitting its write. */
	reviewContinuationRepository(repositoryId: string): ReviewContinuationObservation | null {
		const binding = this.#connectedGitHubRepository(zodParse(id, repositoryId));
		if (!binding) return null;
		return {
			...binding,
			policyRevision: this.#storedReviewContinuationConsent(binding)?.revision ?? null,
		};
	}

	#connectedGitHubRepository(repositoryId: string): ReviewContinuationRepositoryBinding | null {
		if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return null;
		const repository = this.#db
			.select({
				externalId: schema.repositories.externalId,
				installationId: schema.repositories.installationId,
			})
			.from(schema.repositories)
			.where(
				and(
					eq(schema.repositories.id, repositoryId),
					eq(schema.repositories.provider, "github"),
					isNull(schema.repositories.removedAt),
				),
			)
			.get();
		const installationId = repository?.installationId;
		if (!installationId) return null;
		const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
			`check-evidence-connection:${installationId}`,
		);
		if (!scope || this.#reviewContinuationConnectionRefusal(installationId, scope.token))
			return null;
		const binding = v.safeParse(reviewContinuationRepositoryBinding, {
			repositoryId,
			externalId: repository.externalId,
			installationId,
			connection: scope.token,
			epoch: this.#evidenceLifetime(installationId, repository.externalId),
		});
		return binding.success ? binding.output : null;
	}

	/** Only the authenticated owner action supplies the actor and the observed binding. */
	setReviewContinuationConsent(
		binding: ReviewContinuationObservation,
		reviewerIds: string[],
		by: string,
	): boolean {
		const expected = zodParse(reviewContinuationObservation, binding);
		const reviewers = zodParse(reviewContinuationReviewers, reviewerIds);
		const actor = zodParse(id, by);
		return this.#write(() => {
			const live = this.#connectedGitHubRepository(expected.repositoryId);
			if (!live || !sameReviewContinuationBinding(live, expected)) return false;
			const current = this.#storedReviewContinuationConsent(live);
			if ((current?.revision ?? null) !== expected.policyRevision) return false;
			if (
				reviewers.length > 0 &&
				current?.by === actor &&
				current.reviewers.length === reviewers.length &&
				reviewers.every((reviewer, index) => current.reviewers[index] === reviewer)
			)
				return true;
			// An empty list retains only a revoked policy version, so an older grant in
			// flight cannot become current after this revoke commits.
			this.ctx.storage.kv.put(REVIEW_CONTINUATION_CONSENT + live.repositoryId, {
				...live,
				registryId: this.ctx.id.toString(),
				reviewers,
				revision: crypto.randomUUID(),
				by: actor,
				at: Date.now(),
			} satisfies ReviewContinuationConsent);
			return true;
		});
	}

	#storedReviewContinuationConsent(binding: ReviewContinuationRepositoryBinding) {
		const policy = v.safeParse(
			storedReviewContinuationConsent,
			this.ctx.storage.kv.get(REVIEW_CONTINUATION_CONSENT + binding.repositoryId),
		);
		return policy.success &&
			policy.output.registryId === this.ctx.id.toString() &&
			sameReviewContinuationBinding(policy.output, binding)
			? policy.output
			: null;
	}

	/** Reads consent and ownership for a signed receipt, for both sides of the provider read. */
	reviewContinuationEvidence(input: ReviewContinuationInput) {
		return readReviewContinuationEvidence(this.#db, input, (receipt, provenance) =>
			this.#reviewContinuationConsent(receipt, provenance),
		);
	}

	/** Resolves committed history against today's eligible evidence without changing the receipt. */
	reviewContinuationClaimEvidence(input: ReviewContinuationInput) {
		const current = this.reviewContinuationEvidence(input);
		if (!current.eligible) return current;
		const claim = readReviewReceipt(this.#db, input)?.admissionClaim;
		if (!claim) return { eligible: false, reason: "claim_missing" } as const;
		const parsed = v.safeParse(reviewContinuationSnapshot, claim.evidence);
		const snapshot = v.safeParse(reviewContinuationSnapshot, current);
		if (
			!parsed.success ||
			!snapshot.success ||
			JSON.stringify(parsed.output) !== JSON.stringify(snapshot.output)
		)
			return { eligible: false, reason: "claim_changed" } as const;
		return snapshot.output;
	}

	/** Internal compare-and-write for a trusted caller's previously matched local observation. */
	claimReviewContinuation(observed: ReviewContinuationSnapshot): ReviewContinuationClaimResult {
		const refused = { status: "refused", reason: "evidence_changed" } as const;
		const parsed = v.safeParse(reviewContinuationSnapshot, observed);
		if (!parsed.success || forgottenMove(this.ctx.storage)) return refused;
		const snapshot = parsed.output;
		const { expected, installationId } = snapshot;
		const input = {
			provider: "github",
			repositoryExternalId: expected.repositoryId,
			installationId,
			pullNumber: expected.pullNumber,
			reviewCommit: expected.commitSha,
			reviewId: expected.reviewId,
			reviewerId: expected.reviewerId,
		} as const;
		return this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return refused;
			const receipt = readReviewReceipt(this.#db, input);
			if (!receipt || receipt.id !== snapshot.receiptId) return refused;
			if (receipt.admissionClaim) {
				const claim = receipt.admissionClaim;
				if (claim.evidence.installationId !== installationId) return refused;
				return { status: "already_claimed", claim };
			}
			const current = this.reviewContinuationEvidence(input);
			// Parse both with the same schema so the comparison covers the entire snapshot
			// in a fixed field order, independent of how the caller serialized it.
			const matched = v.safeParse(reviewContinuationSnapshot, current);
			if (!matched.success || JSON.stringify(snapshot) !== JSON.stringify(matched.output))
				return refused;
			const claim = { claimedAt: Date.now(), evidence: matched.output };
			return writeReviewContinuationClaim(this.#db, claim) ? { status: "claimed", claim } : refused;
		});
	}

	#reviewContinuationConsent(
		input: ReviewContinuationInput,
		{ connection, epoch, repositoryId }: ReviewContinuationBinding,
	): ReviewContinuationRefusal | { policyRevision: string; consentedAt: number } {
		if (moveStateNow(this.ctx.storage, Date.now())) {
			return { eligible: false, reason: "workspace_moving" };
		}
		if (this.workspaceIsDeleted()) {
			return { eligible: false, reason: "workspace_deleted" };
		}
		const { installationId, repositoryExternalId: externalId, reviewerId } = input;
		const refusal = this.#reviewContinuationConnectionRefusal(installationId, connection);
		if (refusal) return refusal;
		if (epoch !== this.#evidenceLifetime(installationId, externalId)) {
			return { eligible: false, reason: "lifetime_changed" };
		}
		const policy = this.#storedReviewContinuationConsent({
			repositoryId,
			externalId,
			installationId,
			connection,
			epoch,
		});
		if (!policy?.reviewers.length) return { eligible: false, reason: "opt_in_missing" };
		if (!policy.reviewers.includes(reviewerId))
			return { eligible: false, reason: "reviewer_not_allowed" };
		return { policyRevision: policy.revision, consentedAt: policy.at };
	}

	#reviewContinuationConnectionRefusal(
		installation: string,
		connection: string,
	): ReviewContinuationRefusal | undefined {
		if (this.ctx.storage.kv.get(`check-evidence-retired:${installation}:${connection}`)) {
			return { eligible: false, reason: "installation_retired" };
		}
		if (this.#evidenceDisconnecting.has(installation)) {
			return { eligible: false, reason: "installation_reconnecting" };
		}
		const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
			`check-evidence-connection:${installation}`,
		);
		if (scope && !scope.removed && scope.token !== connection) {
			return { eligible: false, reason: "installation_replaced" };
		}
		if (!scope || scope.removed) {
			return { eligible: false, reason: "installation_removed" };
		}
	}

	applyScan(repositoryId: string, scan: ScanResult): ScanOutcome {
		return this.#scans.applyScan(repositoryId, scan);
	}

	recordScanError(repositoryId: string, message: string): boolean {
		return this.#scans.recordScanError(repositoryId, message);
	}

	/**
	 * Begins the scheduled runs that are due, works through the scans that are and destroys the
	 * conversations of people who deleted their accounts, then sets the alarm for what comes next.
	 */
	// Repository wikis. Members read them; owners and admins have them written, which
	// spends the workspace's key. `WikiWorkflow` in the app writes one, calling the methods below
	// that take a generation, for it alone.

	listWikis(): WikiEntry[] {
		return this.#wikis.list();
	}

	getWiki(repositoryId: string): WikiDetail | null {
		return this.#wikis.get(repositoryId);
	}

	getWikiPage(repositoryId: string, number: string): WikiPage | null {
		return this.#wikis.getPage(repositoryId, number);
	}

	/** Every page of the wiki in reading order, with the repository's name as its host spells it. */
	readWiki(repositoryId: string): { repoName: string; pages: WikiPage[] } | null {
		return this.#wikis.read(repositoryId);
	}

	/** The id of the live repository named `owner/name`, ignoring case, as DeepWiki names one. */
	wikiRepositoryNamed(fullName: string): string | null {
		return this.#wikis.repositoryNamed(fullName);
	}

	/**
	 * Has the repository's wiki written, by the provider's model the member chose, with the
	 * workspace's key. Returns the generation's id, or why it cannot start.
	 */
	startWiki(
		repositoryId: string,
		input: WikiStartInput,
		startedBy: string,
	): Promise<{ generation: string } | ProviderRefusal> {
		return this.#wikis.start(repositoryId, input, startedBy);
	}

	/**
	 * Reads what planning needs, for `WikiWorkflow` alone: the repository's files at the head of its
	 * default branch, the docs worth reading first, `.devin/wiki.json`, and the workspace's key,
	 * opened, which the workflow keeps in memory for the step. A plan already saved, by a try of the
	 * step whose answer was lost, comes back as its number of pages, so it is not asked for again.
	 */
	wikiPlanContext(
		generationId: string,
	): Promise<WikiPlanContext | { planned: number } | ProviderRefusal> {
		return this.#wikis.planContext(generationId);
	}

	/** Keeps the plan `WikiWorkflow` made, for it alone. Returns how many pages there are. */
	wikiSavePlan(
		generationId: string,
		plan: WikiPlanInput,
		usage: WikiUsage,
	): Promise<number | ProviderRefusal> {
		return this.#wikis.savePlan(generationId, plan, usage);
	}

	/**
	 * Reads what writing one page needs, for `WikiWorkflow` alone: the page, the wiki's outline, its
	 * files' text at the generation's commit, and the workspace's key, opened.
	 */
	wikiPageContext(
		generationId: string,
		position: number,
	): Promise<WikiPageContext | ProviderRefusal> {
		return this.#wikis.pageContext(generationId, position);
	}

	/** Keeps a page `WikiWorkflow` wrote, for it alone. False when the wiki is no longer written. */
	wikiSavePage(
		generationId: string,
		position: number,
		page: WikiPageInput,
		usage: WikiUsage,
	): boolean {
		return this.#wikis.savePage(generationId, position, page, usage);
	}

	/** Makes the finished wiki the one people read, for `WikiWorkflow` alone. */
	wikiFinish(generationId: string): boolean {
		return this.#wikis.finish(generationId);
	}

	/** Records why the wiki was not written, for `WikiWorkflow` alone. */
	wikiFail(generationId: string, message: string): boolean {
		return this.#wikis.fail(generationId, message);
	}

	/** Where to read a repository from, GitHub or GitLab, or why it cannot be read here. */
	async #sourceOf(
		repository: schema.RepositoryRow,
	): Promise<RepositorySource | { unavailable: string }> {
		return repository.provider === "gitlab"
			? this.#gitlab.source(repository)
			: sourceFor(this.env as SourceEnv, repository);
	}

	override async alarm(): Promise<void> {
		const moving = moveStateNow(this.ctx.storage, Date.now());
		if (moving === "sealed" || moving === "importing") return;
		if (moving === "frozen") {
			// A move under way: the work waits. One that died lets the freeze lapse, and work resumes.
			const until = freezeEnds(this.ctx.storage);
			if (until !== null) await this.ctx.storage.setAlarm(until);
			return;
		}
		// A freeze that lapsed ends here, if a restart hasn't ended it.
		thaw(this.ctx.storage);
		// A registry retained only so workspace deletion can finish starts no more work.
		if (this.ctx.storage.kv.get(WORKSPACE_DELETED)) return;
		const pending = this.#write(() =>
			takeDueTrackReports(this.#db, Date.now(), TRACK_REPORTS_PER_ALARM),
		);
		const links = this.#write(() => claimReleaseLinks(this.#db, Date.now()));
		const watchdog = this.#write(() => {
			const config = devinWatchdogActiveConfigFor(this.env as DevinWatchdogEnv, this.ctx.id.name);
			reconcileDevinWatchdogBindings(this.#db, config, Date.now());
			return claimDueDevinWatchdogs(this.#db, Date.now());
		});
		const dueEvidence: string[] = [];
		for (const [key, work] of this.#evidenceStatus.statusWork()) {
			if (work.nextAt <= Date.now()) dueEvidence.push(key);
			if (dueEvidence.length === 4) break;
		}
		await Promise.all([
			this.#maintainRegistry(),
			this.#flushPullRequestReconciliations(Date.now()),
			pending.length === 0 ? undefined : this.#deliverTrackReports(pending),
			links.length === 0 ? undefined : this.#deliverReleaseLinks(links),
			watchdog.length === 0 ? undefined : this.#observeDevinWatchdogs(watchdog),
			...dueEvidence.map(async (key) => {
				try {
					await this.#evidenceStatus.flush(key);
				} catch (error) {
					console.error(
						`A check evidence status was not written: ${
							error instanceof GitHubError ? `GitHub answered ${error.status}: ` : ""
						}${error instanceof Error ? error.message : String(error)}`,
						error,
					);
				}
			}),
		]);
		await this.#scheduleAlarm();
	}

	async #maintainRegistry(): Promise<void> {
		this.#sweepPullRequestEvidenceRetentions(Date.now());
		this.#sweepExpiredRuns();
		await this.#reconcileSandboxAdmissions();
		await this.#retrySandboxSettlements();
		await this.#runSchedules();
		await this.#runReviews();
		sweepCheckReceipts(this.#db, Date.now());
		await this.#checkContinuations.run();
		const due = dueScans(this.#db, Date.now(), SCANS_PER_ALARM);
		for (const request of due) await this.#scan(request);
		await this.#destroyDueConversations();
	}

	/** One that fails waits for its turn again, and the others go on. */
	async #destroyDueConversations(): Promise<void> {
		const now = Date.now();
		await Promise.all(
			dueConversations(this.#db, now, DESTROYS_PER_ALARM).map(async (conversationId) => {
				try {
					await this.destroyConversation(conversationId);
					this.#write(() => noteDestroyed(this.#db, conversationId));
				} catch (error) {
					console.error("registry: a deleted person's conversation was not destroyed", {
						conversationId,
						error: error instanceof Error ? error.message : String(error),
					});
					this.#write(() => noteDestroyFailed(this.#db, conversationId, now));
				}
			}),
		);
	}

	/**
	 * Every conversation of the workspace's, nested ones too, and those still waiting to be destroyed,
	 * for the app to delete with it: each is a Durable Object of its own, with its messages, traces and
	 * sandbox. The registry goes after, and nothing else would know of them.
	 */
	conversationIds(): string[] {
		if (forgottenMove(this.ctx.storage)) return [];
		const listed = this.#db
			.select({ id: schema.conversations.id })
			.from(schema.conversations)
			.all()
			.map((row) => row.id);
		return [...listed, ...queuedConversations(this.#db)];
	}

	/**
	 * The conversations a workspace deletion has not finished yet. Destroying one does not take it
	 * out of the registry's tables, so the deletion notes it here and a retry skips it.
	 */
	conversationsToDestroy(): string[] {
		const storage = this.ctx.storage;
		return this.conversationIds()
			.filter((id) => !storage.kv.get(FORGOTTEN_CONVERSATION + id))
			.map((id) => ({ id, failures: storage.kv.get<number>(DELETION_FAILURE + id) ?? 0 }))
			.sort((a, b) => a.failures - b.failures)
			.map(({ id }) => id);
	}

	/** Records conversations whose objects a workspace deletion destroyed or forgot. */
	noteConversationsDestroyed(ids: string[]): void {
		const storage = this.ctx.storage;
		storage.transactionSync(() => {
			for (const id of ids) storage.kv.put(FORGOTTEN_CONVERSATION + id, true);
		});
	}

	/** Records conversations whose objects a workspace deletion could not destroy this time. */
	noteConversationDeletionFailed(ids: string[]): void {
		const storage = this.ctx.storage;
		storage.transactionSync(() => {
			for (const id of ids) {
				storage.kv.put(
					DELETION_FAILURE + id,
					(storage.kv.get<number>(DELETION_FAILURE + id) ?? 0) + 1,
				);
			}
		});
	}

	/** Whether workspace deletion has begun, for this package and the app's overrides. */
	protected workspaceIsDeleted(): boolean {
		return this.ctx.storage.kv.get(WORKSPACE_DELETED) === true;
	}

	/** Stops the retained registry's scheduled and review work once its workspace is deleted. */
	markWorkspaceDeleted(): void {
		this.ctx.storage.kv.put(WORKSPACE_DELETED, true);
	}

	// RPC for moving the workspace's objects somewhere else (`move.ts`), which the app does from its
	// daily run when the deployment keeps workspaces in a jurisdiction. Nothing else calls these.

	/**
	 * Freezes the registry for a move to `to` and says what it holds, with the conversations that
	 * move with it; or that it moved before; or that turns are under way, which the move waits for.
	 */
	async moveOut(token: string, to: string): Promise<RegistryMoveOut> {
		if (forgottenMove(this.ctx.storage)) throw new Error(MOVING_MESSAGE);
		const now = Date.now();
		const conversations = this.conversationIds();
		if (moveStateNow(this.ctx.storage, now) !== "sealed") {
			const busy = runningRuns(this.#db, now) + wikisUnderway(this.#db, now);
			if (busy > 0 || this.#evidencePublishing.size > 0)
				return { busy: busy + this.#evidencePublishing.size };
		}
		// The workspace's secrets stay sealed under this object's id wherever it moves, so the id
		// travels with its keys (`#sealerOf`).
		if (this.ctx.storage.kv.get(SECRETS_SCOPE) === undefined) {
			this.ctx.storage.kv.put(SECRETS_SCOPE, this.ctx.id.toString());
		}
		// No await separates this final readiness decision from freezeForMove's synchronous freeze.
		if (this.#evidencePublishing.size > 0) return { busy: this.#evidencePublishing.size };
		const out = await freezeForMove(this.ctx.storage, token, to, now, (storage) => {
			// A freeze blinds the watchdog scan: a session going working inside the
			// freeze window leaves no trace once it waits again, and the scan would
			// resurrect the stale READY episode after thaw. The freeze's own
			// transaction is the one write a move allows, so every live scan episode
			// is revoked here atomically with the freeze itself — abort, lapse, seal
			// or completion are all covered because the invalidation has already
			// happened. The right-hand column reference reads the row's old value,
			// so the revocation marker keeps the exact evidence it retires. After
			// thaw only a fresh READY can dispatch.
			storage.sql.exec(
				`UPDATE devin_watchdog_sessions
				SET scan_revoked_evidence_id = scan_evidence_id,
					scan_evidence_id = NULL,
					scan_handoff_key = NULL
				WHERE scan_evidence_id IS NOT NULL`,
			);
			// Outstanding poll leases die with the freeze too: a poll that started
			// before it would otherwise settle pre-freeze observations after thaw —
			// restoring the very evidence this transaction retires — because its
			// settle fences on the lease still being there. With the lease gone the
			// settle matches nothing, and the row simply becomes due again.
			storage.sql.exec(
				`UPDATE devin_watchdog_sessions SET lease_id = NULL WHERE lease_id IS NOT NULL`,
			);
		});
		if (!out.frozen) return { ...out, conversations };
		// The alarm's work waits for the move. If the move dies, the alarm ends the freeze.
		const until = freezeEnds(this.ctx.storage);
		if (until !== null) await this.ctx.storage.setAlarm(until);
		return { ...out, conversations };
	}

	/** The next page of the frozen registry's rows, about `chars` of them at most. */
	moveRead(token: string, cursor: MoveCursor, chars?: number): MovePage {
		return readForMove(this.ctx.storage, token, cursor, Date.now(), chars);
	}

	/** The next page of the frozen registry's key-value pairs. */
	moveReadKeys(token: string, after: string | null): MoveKeys {
		return readKeysForMove(this.ctx.storage, token, after, Date.now());
	}

	/**
	 * Seals the registry once the workspace's copy is checked, which commits the move: from then
	 * on its tables refuse every write.
	 */
	async moveSeal(token: string | null, to: string): Promise<void> {
		await sealForMove(this.ctx.storage, token, to, Date.now());
	}

	/** The old registry keeps the list until all of its conversations have been forgotten. */
	moveConversationsToForget(): string[] {
		const storage = this.ctx.storage;
		if (forgetState(storage, REGISTRY_STARTUP) !== "sealed") return [];
		return this.conversationIds().filter((id) => !storage.kv.get(FORGOTTEN_CONVERSATION + id));
	}

	moveNoteForgotten(ids: string[]): void {
		const storage = this.ctx.storage;
		const state = forgetState(storage, REGISTRY_STARTUP);
		if (state === "already") return;
		if (state !== "sealed") throw new Error("Only a sealed registry can record forgotten copies.");
		storage.transactionSync(() => {
			for (const id of ids) storage.kv.put(FORGOTTEN_CONVERSATION + id, true);
		});
	}

	async moveForget(): Promise<MoveForgetResult> {
		if (this.moveConversationsToForget().length > 0) {
			throw new Error("The registry still lists conversations to forget.");
		}
		const result = await forgetSealed(this.ctx.storage, Date.now(), undefined, REGISTRY_STARTUP);
		if (result === "forgotten") this.#sealer = undefined;
		return result;
	}

	/** Ends the freeze of a move that gave up, so the workspace works where it is. */
	async moveThaw(token: string): Promise<Thawed> {
		const thawed = thawAfterMove(this.ctx.storage, token);
		if (thawed === "thawed") await this.ctx.storage.setAlarm(Date.now());
		return thawed;
	}

	/** Empties this registry, if it holds no live workspace, to take the rows of a move. */
	async moveIn(token: string, manifest: MoveManifest): Promise<void> {
		// The migration ledger isn't part of a copy, so restore it when moving back here.
		if (forgottenMove(this.ctx.storage)) await migrate(this.#db, migrations);
		const fresh = [schema.projects, schema.repositories, schema.conversations, schema.runs].every(
			(table) => this.#db.select().from(table).limit(1).all().length === 0,
		);
		if (!mayImport(this.ctx.storage, fresh)) {
			throw new Error("This registry holds a workspace, so it can't take another's rows.");
		}
		await beginImport(this.ctx.storage, token, manifest);
		this.#sealer = undefined;
	}

	/** Writes a page of the moving workspace's rows. */
	moveWrite(token: string, page: MoveRows[]): void {
		writeForMove(this.ctx.storage, token, page);
	}

	/** Writes a page of the moving registry's key-value pairs. */
	moveWriteKeys(token: string, entries: [string, unknown][]): void {
		writeKeysForMove(this.ctx.storage, token, entries);
	}

	/** Checks the copied rows against what the registry held. */
	moveCheck(token: string, manifest: MoveManifest): void {
		checkCopy(this.ctx.storage, token, manifest);
	}

	/** A hash of each table's rows and of the key-value pairs, for a move's two ends to compare. */
	moveDigest(): Promise<Record<string, string>> {
		return digestForMove(this.ctx.storage);
	}

	/**
	 * Ends a move into this registry, which holds the workspace from now on, and runs its alarm,
	 * which plans the next one from what came over.
	 */
	async moveStart(from: string): Promise<void> {
		await endImport(this.ctx.storage, from, Date.now());
		// Its secrets open under the scope that came over with the keys.
		this.#sealer = undefined;
		await this.ctx.storage.setAlarm(Date.now());
	}

	/**
	 * Where the workspace was before it moved here: "" for outside any jurisdiction, null if it
	 * never moved. Its conversations' old objects are sealed there after the move.
	 */
	protected movedFrom(): string | null {
		return movedFrom(this.ctx.storage);
	}

	/** Deletes everything, when the workspace is deleted. */
	async destroy(): Promise<void> {
		await this.ctx.storage.deleteAll();
		// This instance stays in memory until it is evicted, and answers as an empty registry.
		await migrate(this.#db, migrations);
	}

	/**
	 * Scans one repository and applies the result. Other calls may run while the scan waits on
	 * GitHub; its writes come after, each in a transaction of its own.
	 */
	async #scan(request: schema.ScanRequestRow): Promise<void> {
		const repository = this.#db
			.select()
			.from(schema.repositories)
			.where(eq(schema.repositories.id, request.repositoryId))
			.get();
		if (!repository || repository.removedAt !== null) {
			this.#write(() => finishScan(this.#db, request));
			return;
		}
		const source =
			repository.provider === "gitlab"
				? await this.#gitlab.source(repository)
				: sourceFor(this.env as SourceEnv, repository);
		if ("unavailable" in source) {
			// Trying again changes nothing until the server is set up differently.
			this.#write(() => {
				recordScanError(this.#db, repository.id, source.unavailable, Date.now());
				finishScan(this.#db, request);
			});
			return;
		}
		const startedAt = Date.now();
		try {
			const result = await scanRepository(this.#db, source, repository, startedAt, request.force);
			// Validated like a scan from outside: a bug in an adapter must not store bad data.
			const scan = result === null ? null : zodParse(scanResult, result);
			this.#write(() => {
				if (scan !== null) applyScan(this.#db, repository.id, scan, Date.now());
				finishScan(this.#db, request);
			});
		} catch (error) {
			const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
			console.error(`registry: scanning ${repository.owner}/${repository.name} failed`, message);
			this.#write(() => {
				recordScanError(this.#db, repository.id, message || "The scan failed", Date.now());
				retryScan(this.#db, request, Date.now());
			});
		}
	}

	/** The id of the live repository with this provider id, if the registry has one. */
	#liveRepositoryOf(provider: string, externalId: string): string | undefined {
		return this.#db
			.select({ id: schema.repositories.id })
			.from(schema.repositories)
			.where(
				and(
					eq(schema.repositories.provider, zodParse(repositoryProvider, provider)),
					eq(schema.repositories.externalId, zodParse(registryKey, externalId)),
					isNull(schema.repositories.removedAt),
				),
			)
			.get()?.id;
	}

	/** Sets the alarm for the next registry maintenance or delivery. */
	async #scheduleAlarm(): Promise<void> {
		const now = Date.now();
		// A move owns the alarm while a workspace is frozen, importing or sealed.
		if (moveStateNow(this.ctx.storage, now)) return;
		const due = [
			// A freeze that lapsed still blocks writes until the alarm ends it, and alarms can start late.
			freezeEnds(this.ctx.storage),
			nextScanAt(this.#db),
			nextScheduleAt(this.#db),
			nextReviewAt(this.#db),
			nextCheckReceiptAt(this.#db),
			nextCheckSweepAt(this.#db),
			nextRunExpiryAt(this.#db),
			nextDestroyAt(this.#db),
			nextTrackReportAt(this.#db),
			nextReleaseLinkAt(this.#db),
			nextDevinWatchdogAt(this.#db) ??
				(devinWatchdogActiveConfigFor(this.env as DevinWatchdogEnv, this.ctx.id.name) === null
					? null
					: now),
			this.#nextPullRequestEvidenceRetentionAt(),
			this.#nextPullRequestReconciliationAt(),
			this.#nextSandboxMaintenanceAt(now),
		].filter((at) => at !== null);
		let earliest = due.length > 0 ? Math.min(...due) : null;
		for (const [, work] of this.#evidenceStatus.statusWork())
			earliest = earliest === null ? work.nextAt : Math.min(earliest, work.nextAt);
		if (earliest !== null) await this.ctx.storage.setAlarm(Math.max(earliest, now));
		else await this.ctx.storage.deleteAlarm();
	}

	/**
	 * Opens a conversation for each scheduled run that is due, in one write, then begins the runs.
	 * A run that cannot begin is noted on its delivery, as a webhook's is.
	 */
	async #runSchedules(): Promise<void> {
		const now = Date.now();
		const starts = this.#write(() => {
			if (this.workspaceIsDeleted()) return [];
			return dueSchedules(this.#db, now).flatMap((trigger) => {
				const admitted = admitScheduledRun(this.#db, trigger, now);
				return admitted.status === "start" ? [admitted] : [];
			});
		});
		for (const { conversationId, text, attemptId } of starts) {
			let outcome: TriggerTurnOutcome;
			try {
				outcome = await this.startTriggerTurn(conversationId, text, attemptId);
			} catch (error) {
				console.error(
					"registry: a scheduled run could not be started",
					error instanceof Error ? error.message : String(error),
				);
				outcome = { runId: null, error: "The run could not be started" };
			}
			if (outcome.runId === null) {
				const { error } = outcome;
				this.#write(() => {
					const delivery = deliveryOf(this.#db, conversationId, attemptId);
					if (delivery) settleDelivery(this.#db, delivery, { error });
				});
			}
		}
	}

	/**
	 * Begins a trigger's run in the conversation opened for it, as the app's gateway does for a
	 * webhook's delivery. The runtime is not this package's to reach, so here it cannot: the app's
	 * Worker exports a `RegistryDO` that does (`apps/web/src/server/registry-do.ts`).
	 */
	protected async startTriggerTurn(
		_conversationId: string,
		_text: string,
		_attemptId: string,
	): Promise<TriggerTurnOutcome> {
		return { runId: null, error: "This server does not start scheduled runs" };
	}

	/**
	 * Begins the run of an admitted review in the conversation opened for it. The runtime is not
	 * this package's to reach, so here it cannot: the app's Worker exports a `RegistryDO` that does
	 * (`apps/web/src/server/registry-do.ts`).
	 */
	protected async startReviewTurn(
		_conversationId: string,
		_attemptId: string,
	): Promise<TriggerTurnOutcome> {
		return { runId: null, error: "This server does not run reviews" };
	}

	/**
	 * Reads a pull request as GitHub has it now, for a review about to be admitted: its state, the
	 * commit its branch is at and whether it is a draft; "gone" when GitHub has no such pull
	 * request; null when it cannot be read here, which keeps the review queued to be read again:
	 * only GitHub's word that the pull request is open at the reviewed head makes its delivery. The
	 * registry reads it outside its synchronous writes, and only then makes the delivery.
	 */
	protected async readReviewPull(
		repository: SandboxRepository,
		number: number,
		_head: string,
	): Promise<ReviewPullState | "gone" | null> {
		return readPullState(this.env as SourceEnv, repository, number);
	}

	/**
	 * Admits the reviews that are due, then begins their runs. Each is first held to the pull
	 * request as GitHub has it now, read outside the registry's write: one that closed or moved on
	 * since the builder's run ends as skipped and makes no delivery. The rest are admitted in one
	 * write. A review the workspace's sandboxes cannot take yet stays queued and is tried again, up
	 * to six times in a day (`./pull-request-reviews.ts`).
	 */
	async #runReviews(): Promise<void> {
		const now = Date.now();
		const due = this.#write(() => {
			expireReviews(this.#db, now);
			return dueReviews(this.#db, now, REVIEWS_PER_ALARM);
		});
		const live = await Promise.all(
			due.map(async (review): Promise<ReviewPullState | "gone" | "unreachable" | null> => {
				const repository = reviewRepository(this.#db, review);
				// A repository that cannot be reached fails the review when it is admitted, and there is
				// no pull request to read.
				if ("problem" in repository) return "unreachable";
				try {
					return await this.readReviewPull(repository, review.number, review.head);
				} catch (error) {
					console.error(
						"registry: a pull request to review was not read",
						error instanceof Error ? error.message : String(error),
					);
					return null;
				}
			}),
		);
		const starts = this.#write(() => {
			if (this.workspaceIsDeleted()) return [];
			return due.flatMap((queued, at) => {
				// As it is now: a write may have changed or settled it while GitHub was read.
				const review = dueReview(this.#db, queued.id, now);
				if (!review) return [];
				const read = live[at] ?? null;
				// The repository's own problem is the review's to fail, when begun: GitHub is not asked.
				if (read !== "unreachable" && !holdToPull(this.#db, review, read, now)) return [];
				const admitted = admitReview(this.#db, review, now);
				return admitted.status === "start" ? [admitted] : [];
			});
		});
		for (const { conversationId, attemptId } of starts) {
			let outcome: TriggerTurnOutcome;
			try {
				outcome = await this.startReviewTurn(conversationId, attemptId);
			} catch (error) {
				console.error(
					"registry: a review could not be started",
					error instanceof Error ? error.message : String(error),
				);
				outcome = { runId: null, error: "The review could not be started" };
			}
			if (outcome.runId !== null) continue;
			const { error } = outcome;
			this.#write(() => {
				// The runtime settled the review itself when it refused or skipped it. What is left is a
				// failure nobody noted, which may pass: the review is tried again.
				const review = reviewOfConversation(this.#db, conversationId);
				const delivery = deliveryOf(this.#db, conversationId, attemptId);
				if (delivery) settleDelivery(this.#db, delivery, { error });
				if (review?.status === "queued") retryReview(this.#db, review, Date.now(), error);
			});
		}
	}

	/**
	 * Destroys a conversation's Durable Object, with its messages, traces and sandbox. The runtime is
	 * not this package's to reach, so here it fails and the conversation waits; the app's Worker
	 * exports a `RegistryDO` that does (`apps/web/src/server/registry-do.ts`).
	 */
	protected async destroyConversation(_conversationId: string): Promise<void> {
		throw new Error("This server does not reach its conversations");
	}

	/**
	 * Tells whoever runs the server that its sandboxes have spent `share` percent of the month's
	 * budget: at 100 they stop until the month ends. Each share is told once a month, by the
	 * registry whose report passed it. This package cannot reach anyone, so here it only logs; the
	 * app's Worker exports a `RegistryDO` that emails (`apps/web/src/server/registry-do.ts`).
	 */
	protected async sandboxBudgetPassed(passed: SandboxBudgetPassed): Promise<void> {
		console.warn(
			`registry: sandboxes have spent ${passed.share}% of the budget for ${passed.month}: $${passed.spent.toFixed(2)} of $${passed.budget}`,
		);
	}

	/** The app's Worker emails the workspace's owners when a share of its minutes is used. */
	protected async sandboxMinutesPassed(passed: SandboxMinutesPassed): Promise<void> {
		console.warn(
			`registry: workspace ${this.ctx.id.name ?? this.ctx.id.toString()} has used ${passed.share}% of its sandbox minutes for ${passed.month}`,
		);
	}

	/** Claims each model-key cap email in the same write that closes the run. */
	#modelKeyCapAlerts(startedAt: number): ModelKeyCapPassed[] {
		const row = modelKeyCapsOf(this.#db);
		const now = Date.now();
		const today = utcDay(startedAt);
		const month = utcMonth(startedAt);
		const periods = [
			{
				kind: "day" as const,
				period: new Date(today.start).toISOString().slice(0, 10),
				cap: modelKeyCap(row.dailyCap),
				capMicros: modelKeyCapMicros(row.dailyCap),
				from: today.start,
				to: today.end,
				resetsOn: new Date(today.end).toISOString().slice(0, 10),
			},
			{
				kind: "month" as const,
				period: month.name,
				cap: modelKeyCap(row.monthlyCap),
				capMicros: modelKeyCapMicros(row.monthlyCap),
				from: month.start,
				to: month.end,
				resetsOn: sandboxMonthResetsOn(month),
			},
		];
		const passed: ModelKeyCapPassed[] = [];
		for (const period of periods) {
			if (period.cap === null || period.cap <= 0 || period.capMicros === null) continue;
			const spentMicros = keyedProviderCost(this.#db, period.from, period.to);
			for (const share of [80, 100] as const) {
				const threshold = period.capMicros.numerator * BigInt(share);
				const spent = BigInt(spentMicros) * 100n * period.capMicros.denominator;
				if (spent < threshold) continue;
				const existing = this.#db
					.select({ share: schema.modelKeyCapAlerts.share })
					.from(schema.modelKeyCapAlerts)
					.where(
						and(
							eq(schema.modelKeyCapAlerts.kind, period.kind),
							eq(schema.modelKeyCapAlerts.period, period.period),
							eq(schema.modelKeyCapAlerts.share, share),
						),
					)
					.get();
				if (existing) continue;
				this.#db
					.insert(schema.modelKeyCapAlerts)
					.values({ kind: period.kind, period: period.period, share, createdAt: now })
					.run();
				passed.push({
					kind: period.kind,
					period: period.period,
					share,
					spent: spentMicros / 1_000_000,
					cap: period.cap,
					resetsOn: period.resetsOn,
				});
			}
		}
		return passed;
	}

	async #notifyModelKeyCapPassed(passed: ModelKeyCapPassed[]): Promise<void> {
		for (const alert of passed) {
			await this.modelKeyCapPassed(alert).catch((error: unknown) => {
				console.error("registry: telling of a model-key cap failed", error);
				this.ctx.storage.transactionSync(() => {
					this.#db
						.delete(schema.modelKeyCapAlerts)
						.where(
							and(
								eq(schema.modelKeyCapAlerts.kind, alert.kind),
								eq(schema.modelKeyCapAlerts.period, alert.period),
								eq(schema.modelKeyCapAlerts.share, alert.share),
							),
						)
						.run();
				});
			});
		}
	}

	/** The app's Worker emails owners and admins when model-key use passes a cap share. */
	protected async modelKeyCapPassed(passed: ModelKeyCapPassed): Promise<void> {
		console.warn(
			`registry: workspace ${this.ctx.id.name ?? this.ctx.id.toString()} has used ${passed.share}% of its model-key ${passed.kind} cap`,
		);
	}

	/** The months a closing run can still put over a threshold: its own, and the one that just ended. */
	#sandboxUsageChecks(startedAt: number, now: number): { month: UtcMonth; now: number }[] {
		const current = utcMonth(now);
		if (startedAt >= current.start) return [{ month: current, now }];
		return [
			{ month: utcMonth(current.start - 1), now: current.start },
			{ month: current, now },
		];
	}

	/** Claims each alert in the same write that closes the run. */
	#sandboxMinutesAlerts(cap: number, month: UtcMonth, now: number): SandboxMinutesPassed[] {
		const minutes = this.#budget.sandboxSecondsInMonth(month, now) / 60;
		const { kv } = this.ctx.storage;
		const passed: SandboxMinutesPassed[] = [];
		for (const share of SANDBOX_BUDGET_ALERTS) {
			if (minutes < cap * (share / 100)) continue;
			const key = `sandbox-minutes-alert:${month.name}:${share}`;
			if (kv.get(key)) continue;
			kv.put(key, true);
			passed.push({
				share,
				minutes,
				cap,
				month: month.name,
				resetsOn: sandboxMonthResetsOn(month),
			});
		}
		return passed;
	}

	async #notifySandboxMinutes(passed: SandboxMinutesPassed[]): Promise<void> {
		for (const alert of passed) {
			await this.sandboxMinutesPassed(alert).catch((error: unknown) => {
				console.error("registry: telling of the workspace's sandbox minutes failed", error);
				this.ctx.storage.kv.delete(`sandbox-minutes-alert:${alert.month}:${alert.share}`);
			});
		}
	}

	/** Passes an MCP tool-pin event on to the audit log. The pin write stands whether or not that works. */
	#noteMcpToolPinEvents(events: readonly McpToolPinEvent[]): void {
		for (const event of events) {
			this.ctx.waitUntil(
				this.mcpToolPinChanged(event).catch((error: unknown) => {
					console.error(`registry: an MCP tool pin's ${event.action} was not audited`, error);
				}),
			);
		}
	}

	/**
	 * An MCP server's tool definitions were pinned, held or accepted. The audit log is the app's,
	 * in D1, which this package cannot reach: the app's Worker exports a `RegistryDO` that writes
	 * it there (`apps/web/src/server/registry-do.ts`).
	 */
	protected async mcpToolPinChanged(_event: McpToolPinEvent): Promise<void> {}

	/**
	 * An agent remembered or forgot something. The audit log is the app's, in D1, which this
	 * package cannot reach: the app's Worker exports a `RegistryDO` that writes it there
	 * (`apps/web/src/server/registry-do.ts`).
	 */
	protected async memoryChanged(_event: MemoryAgentEvent): Promise<void> {}

	/**
	 * Copies a closed run's usage to the deployment's Analytics Engine dataset, when it binds one
	 * as `USAGE`. A test's registry overrides it to read what was written.
	 */
	protected recordUsage(point: AnalyticsEngineDataPoint): void {
		writeUsage((this.env as UsageSettings).USAGE, point);
	}

	/** The deployment's one sandbox meter, or null when the deployment binds none. */
	#sandboxMeterObject(): {
		object: DurableObjectStub<SandboxMeterDO>;
		workspace: string;
	} | null {
		const meter = (this.env as SandboxSettings).SANDBOX_METER as
			| DurableObjectNamespace<SandboxMeterDO>
			| undefined;
		if (!meter) return null;
		// Each registry is named for its workspace (`registryFor` in the app).
		const workspace = this.ctx.id.name ?? this.ctx.id.toString();
		// One meter for the deployment, kept where it keeps its workspaces.
		const jurisdiction = configuredJurisdiction(
			(this.env as { DURABLE_OBJECT_JURISDICTION?: string }).DURABLE_OBJECT_JURISDICTION,
		);
		return { object: objectsIn(meter, jurisdiction).getByName(METER_NAME), workspace };
	}

	/**
	 * Holds this turn's configured sandbox seconds in the deployment's meter. The meter decides from
	 * measured usage and every workspace's reservations in one transaction, so two workspaces cannot
	 * admit against the same last budget. A marker in this registry lets a later admission release
	 * the hold if the write that begins the run never happened.
	 */
	async #admitSandbox(
		budget: number,
		key: string,
		reserveSeconds: number,
	): Promise<{ admitted: boolean; month: string } | null> {
		const release = this.#sandboxReleasesInFlight.get(key);
		if (release) await release;
		const active = this.#sandboxAdmissionsInFlight.get(key);
		if (active) return active;
		const meter = this.#sandboxMeterObject();
		if (!meter) return null;
		const now = Date.now();
		const month = utcMonth(now);
		const { seconds, measurement } = this.#budget.sandboxMeasurement(month, now);
		const place = admissionKey(key);
		this.ctx.storage.kv.put(place, { month: month.name, createdAt: now });
		const pending = meter.object
			.admit(month.name, meter.workspace, seconds, key, reserveSeconds, budget, measurement)
			.then((reading) => {
				if (!reading.admitted) this.ctx.storage.kv.delete(place);
				this.#tellSandboxBudget(meter.object, reading, budget, month.name);
				return { admitted: reading.admitted, month: month.name };
			});
		this.#sandboxAdmissionsInFlight.set(key, pending);
		this.ctx.waitUntil(this.#scheduleAlarm());
		try {
			return await pending;
		} finally {
			this.#sandboxAdmissionsInFlight.delete(key);
		}
	}

	/** Releases an admission known not to have begun, and forgets its marker only when the meter agrees. */
	async #releaseSandboxAdmission(key: string, month: string): Promise<void> {
		const active = this.#sandboxReleasesInFlight.get(key);
		if (active) return active;
		const meter = this.#sandboxMeterObject();
		if (!meter) throw new Error("The deployment has no sandbox meter");
		const release = meter.object.release(month, meter.workspace, key).then(() => {
			this.ctx.storage.kv.delete(admissionKey(key));
		});
		this.#sandboxReleasesInFlight.set(key, release);
		try {
			await release;
		} finally {
			this.#sandboxReleasesInFlight.delete(key);
		}
	}

	/**
	 * Releases admissions whose run row was never written. A marker is removed in the same
	 * synchronous write that begins its run, so one still here means the registry write failed or
	 * the turn was refused after admission; its meter hold is safe to release. When the run row is
	 * there, only the marker is removed: an unknown run outcome keeps its meter reservation.
	 */
	async #reconcileSandboxAdmissions(): Promise<void> {
		const { kv } = this.ctx.storage;
		for (const [place] of kv.list({ prefix: "sandbox-admission:" })) {
			const pending = kv.get<{
				month: string;
				createdAt?: number;
				retryAt?: number;
			}>(place);
			if (!pending) continue;
			const key = place.slice("sandbox-admission:".length);
			// A meter yes is followed by the run write without another await. Give that write this
			// short grace before treating the marker as abandoned; older markers are crash-safe to
			// reconcile because releasing a reservation the meter never committed is a no-op.
			const now = Date.now();
			const due = pending.retryAt ?? (pending.createdAt ?? 0) + SANDBOX_ADMISSION_WRITE_GRACE_MS;
			if (now < due) continue;
			if (this.#sandboxAdmissionsInFlight.has(key)) {
				kv.put(place, { ...pending, retryAt: now + SANDBOX_ADMISSION_WRITE_GRACE_MS });
				continue;
			}
			const exists = this.#db
				.select({ id: schema.runs.id })
				.from(schema.runs)
				.where(eq(schema.runs.id, key))
				.get();
			if (!exists) {
				try {
					await this.#releaseSandboxAdmission(key, pending.month);
				} catch (error) {
					console.error("registry: the sandbox meter did not release an admission", error);
					if (kv.get(place)) {
						kv.put(place, { ...pending, retryAt: now + SANDBOX_ADMISSION_WRITE_GRACE_MS });
					}
				}
				continue;
			}
			kv.delete(place);
		}
	}

	/**
	 * Settles one closed run in the meter and removes its pending settlement only after the meter
	 * confirms it. Throwing leaves the pending row for the next retry.
	 */
	async #settleSandboxMeter(
		budget: number | null,
		check: { month: UtcMonth; now: number },
		run: string,
	): Promise<void> {
		const reading = await this.#meterSandboxes(budget, check, run);
		if (reading === null) throw new Error("The deployment has no sandbox meter");
		this.ctx.storage.kv.delete(settlementKey(check.month.name, run));
	}

	#nextSandboxMaintenanceAt(now: number): number | null {
		let next: number | null = null;
		for (const prefix of ["sandbox-admission:", "sandbox-settlement:"]) {
			for (const [, pending] of this.ctx.storage.kv.list<{ retryAt?: number; createdAt?: number }>({
				prefix,
			})) {
				const due =
					pending.retryAt ??
					(pending.createdAt === undefined
						? now
						: pending.createdAt + SANDBOX_ADMISSION_WRITE_GRACE_MS);
				next = next === null ? due : Math.min(next, due);
			}
		}
		return next;
	}

	/** Retries meter settlements that failed after their runs had already closed. */
	async #retrySandboxSettlements(): Promise<void> {
		const budget = sandboxLimits(this.env as SandboxSettings).monthlyBudget;
		const now = Date.now();
		const { kv } = this.ctx.storage;
		for (const [place, pending] of kv.list<{ month: UtcMonth; retryAt?: number }>({
			prefix: "sandbox-settlement:",
		})) {
			if (pending.retryAt !== undefined && pending.retryAt > now) continue;
			const rest = place.slice("sandbox-settlement:".length);
			const run = rest.slice(rest.indexOf(":") + 1);
			try {
				await this.#settleSandboxMeter(budget, { month: pending.month, now }, run);
			} catch (error) {
				console.error("registry: the sandbox meter settlement could not be retried", error);
				if (kv.get(place))
					kv.put(place, { ...pending, retryAt: now + SANDBOX_SETTLEMENT_RETRY_MS });
			}
		}
	}

	/** Tells whoever runs the deployment of each budget share the meter passed first. */
	#tellSandboxBudget(
		object: DurableObjectStub<SandboxMeterDO>,
		reading: MeterReading,
		budget: number | null,
		month: string,
	): void {
		if (budget === null) return;
		for (const share of reading.passed) {
			this.ctx.waitUntil(
				this.sandboxBudgetPassed({ share, spent: reading.spent, budget, month }).catch(
					(error: unknown) => {
						console.error("registry: telling of the sandbox budget failed", error);
						return object.unpass(month, share).catch((unpassError: unknown) => {
							console.error("registry: the sandbox budget alert could not be retried", unpassError);
						});
					},
				),
			);
		}
	}

	/**
	 * Reports the workspace's sandbox time this month to the deployment's meter, and reads what the
	 * deployment has spent. Null when there is no meter.
	 */
	async #meterSandboxes(
		budget: number | null,
		check?: { month: UtcMonth; now: number },
		settleKey?: string,
	): Promise<MeterReading | null> {
		const meter = this.#sandboxMeterObject();
		if (!meter) return null;
		const now = check?.now ?? Date.now();
		const month = check?.month ?? utcMonth(now);
		const { seconds, measurement } = this.#budget.sandboxMeasurement(month, now);
		const reading = settleKey
			? await meter.object.settle(
					month.name,
					meter.workspace,
					seconds,
					settleKey,
					budget,
					measurement,
				)
			: await meter.object.record(month.name, meter.workspace, seconds, budget, measurement);
		this.#tellSandboxBudget(meter.object, reading, budget, month.name);
		return reading;
	}

	/**
	 * Why this workspace cannot keep secrets on this server, or null when it can, for the pages
	 * that say so. It is the workspace's answer and not only the server's: one that holds values a
	 * `SECRETS_KEY` sealed, on a server that has none now, keeps nothing until the key is back.
	 */
	secretsState(): SecretsProblem | null {
		const env = this.env as SecretsEnv;
		// Only a server without the key has to look: with one, what the workspace holds changes nothing.
		const holdsExplicit = !env.SECRETS_KEY && sealedCounts(this.ctx.storage.sql).explicit > 0;
		return secretsProblem(env, holdsExplicit);
	}

	/** How many of the workspace's sealed values each of the server's keys sealed. */
	sealedCounts(): SealedCounts {
		return sealedCounts(this.ctx.storage.sql);
	}

	#sealerOf(): Promise<Sealer | { unavailable: string }> {
		// Asked each time, not kept with the sealer: removing what the lost key sealed ends it.
		const problem = this.secretsState();
		if (problem?.kind === "lost-key") return Promise.resolve({ unavailable: problem.message });
		// A workspace that moved keeps the id of the object it began in, which its secrets were
		// sealed under; one that never moved has none stored.
		const scope = this.ctx.storage.kv.get<string>(SECRETS_SCOPE) ?? this.ctx.id.toString();
		this.#sealer ??= sealerFor(this.env as SecretsEnv, scope);
		return this.#sealer;
	}

	/**
	 * Opens a sealed value. One that the key derived from `BETTER_AUTH_SECRET` sealed, on a
	 * server that has a `SECRETS_KEY` now, is sealed again with that and stored in its place, so
	 * the value stops depending on the other secret once it is used. `sealed` is what the place
	 * holds afterwards. A value that cannot be stored again (the workspace is moving, or someone
	 * replaced it meanwhile) is still opened.
	 */
	async #open(
		sealer: Sealer,
		place: string,
		sealed: string,
	): Promise<{ plaintext: string; sealed: string }> {
		const plaintext = await sealer.open(place, sealed);
		if (!sealer.renews(sealed)) return { plaintext, sealed };
		try {
			const renewed = await sealer.seal(place, plaintext);
			const stored = this.#write(() => replaceSealed(this.ctx.storage.sql, sealed, renewed));
			return { plaintext, sealed: stored ? renewed : sealed };
		} catch {
			return { plaintext, sealed };
		}
	}

	// Every write is one synchronous transaction: it applies whole or not at all, and nothing
	// else runs in the middle of it.
	#write<T>(fn: () => T): T {
		if (forgottenMove(this.ctx.storage)) throw new Error(MOVING_MESSAGE);
		return this.ctx.storage.transactionSync(fn);
	}
}

/** The key under which a registry that moved keeps the scope its secrets are sealed with. */
const SECRETS_SCOPE = "secrets.scope";

// Each entry is small even when a workspace has thousands of conversations. The registry's
// erasure removes them with its data, and importing into a sealed registry also clears them.
const FORGOTTEN_CONVERSATION = "move.forgotten-conversation:";
const DELETION_FAILURE = "workspace-delete.failure:";
const WORKSPACE_DELETED = "workspace-delete.deleted";

// The registry records one-time passes on its first wake, even when there is nothing to migrate.
const REGISTRY_STARTUP = { tables: ["registry_passes"] };

export type { ConnectedTrigger, McpOAuthOpened, McpOAuthParts };

/** 32 random bytes in base64url, for an OAuth state. */
function randomToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}
