import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import {
	AIChatAgent,
	type ChatRecoveryContext,
	type ChatRecoveryOptions,
	type OnChatMessageOptions,
} from "@cloudflare/ai-chat";
import { sharedApp } from "@gateweave/agents-github";
import {
	type AgentSnapshot,
	CHANGES_PART,
	conversationBranch,
	EDGE_PART,
	ENGINE_NAMES,
	EVALUATION_RUNNER_POLICY,
	EVALUATION_TOOL_POLICY,
	type EvaluationRuntimePolicy,
	MAX_SANDBOX_STEPS,
	MAX_STEPS,
	OUTSIDE_TASK_MESSAGE_METADATA,
	PULL_REQUEST_TOOL,
	providerMissing,
	RELEASE_SCRIPT_MODEL,
	RELEASE_SCRIPT_PROVIDER,
	REVIEW_SKIPPED,
	type ReleasePilotScope,
	type ReviewOutcome,
	RUN_PART,
	type RunSpan,
	renderReview,
	reviewSummary,
	SANDBOX_NOT_OFFERED,
	SANDBOX_REPOSITORY_PATH,
	type SandboxRepository,
	type SandboxSettings,
	SESSION_ENDED,
	sandboxIdleMinutes,
	TRIGGER_MESSAGE_METADATA,
	type TriggerTurnOutcome,
	TURN_PROGRESS_PART,
	type TurnEdge,
	type TurnMcpServer,
	type TurnVia,
	type WorkersAiSettings,
	workersAiTextDelta,
} from "@gateweave/agents-model";
import { CHAT_PARTS_NOTE } from "@gateweave/agents-model/chat-parts";
import {
	type BackupRow,
	beginImport,
	type ConversationTurn,
	checkCopy,
	clearForgottenStartup,
	digestForMove,
	endImport,
	forgetSealed,
	forgottenMove,
	freezeEnds,
	freezeForMove,
	MOVING_MESSAGE,
	type MoveCursor,
	type MoveForgetResult,
	type MoveKeys,
	type MoveManifest,
	type MoveOut,
	type MovePage,
	type MoveRows,
	mayImport,
	movedFrom,
	moveStateAtStart,
	moveStateNow,
	objectsIn,
	type RegistryDO,
	readForBackup,
	readForMove,
	readKeysForMove,
	sealForMove,
	type Thawed,
	thaw,
	thawAfterMove,
	writeForMove,
	writeKeysForMove,
} from "@gateweave/agents-registry";
import { type Agent, type Connection, type ConnectionContext, getAgentByName } from "agents";
import {
	convertToModelMessages,
	createUIMessageStream,
	createUIMessageStreamResponse,
	streamText,
	type ToolSet,
	toUIMessageStream,
	type UIMessage,
	wrapLanguageModel,
} from "ai";
import * as v from "valibot";
import { type AiFiguresSettings, exportAiFigures } from "./ai-figures";
import type { ChangesPort } from "./changes";
import { type ChatSession, sessionOpening } from "./chat-session";
import {
	CheckEvidenceDelivery,
	completeCheckEvidence,
	createCheckEvidenceOutbox,
	FIRST_CHECK_EVIDENCE_RETRY_SECONDS,
	isCheckEvidenceCurrent,
	type QueuedCheckEvidenceWork,
	queueCheckEvidence,
	sendDueCheckEvidence,
} from "./check-evidence-outbox";
import {
	type CheckoutPort,
	caseRepositoryNote,
	fileRepositoryNote,
	repositoryNote,
	withCheckout,
	withFileCheckout,
} from "./checkout";
import { ClaudeCodeTurn } from "./claude-code";
import { CodexTurn } from "./codex";
import { edgeTools } from "./edges";
import { serveEngineTools } from "./engine-tools";
import {
	type ChunkSink,
	type EnginePort,
	type EngineTurn,
	engineNote,
	historyOf,
	linesOf,
	type SandboxEngine,
	settle,
} from "./engines";
import { FileStore } from "./file-store";
import { forwardTurn } from "./forward-turn";
import { disclosureModel } from "./git-work";
import type { LocalServerPort } from "./local-servers";
import { RegistryOAuthProvider } from "./mcp-oauth";
import { memoryTools } from "./memory-tools";
import { type MeteredRequest, meteredRequest } from "./meter";
import {
	describeFailure,
	failureForLogs,
	type GatewayMetadata,
	type GatewaySettings,
	gatewayOf,
	languageModel,
	SettingsError,
	serverFaultOf,
} from "./models";
import { OpenCodeTurn } from "./opencode";
import {
	type CheckPort,
	type ChecksOptions,
	COMMIT_EMAIL,
	type CommitAuthor,
	gitHubPullRequests,
	type PullRequestMemory,
	type PullRequestMemoryEntry,
	type PullRequestPort,
	type PushPort,
	pullRequestTools,
	type RecordedPullRequest,
} from "./pull-requests";
import { createRunMessages, recordRunMessage, replayHistory, runMessageOf } from "./replay";
import { type ReviewPort, reviewTools } from "./review";
import {
	gitHubReviewPost,
	gitHubReviewReconcile,
	postReviewOnce,
	type ReviewPostMemory,
} from "./review-post";
import {
	gitHubReviewSource,
	prepareReview,
	type ReviewSource,
	reviewCountsOf,
	reviewNote,
} from "./review-turn";
import { createRunReportOutbox, queueRunReport, sendRunReports } from "./run-report-outbox";
import { deletingFileTools, SANDBOX_ROOT, sandboxTools } from "./sandbox-tools";
import { type ParentTargets, startTargetRule } from "./target-rule";
import { createOutbox, queueExport, sendDue } from "./telemetry-export";
import {
	connectTools,
	isMailDraftConnection,
	type McpToolObserver,
	type OAuthProviders,
	type ToolLimitCounter,
} from "./tools";
import {
	closeInterruptedRuns,
	completeToolCallReport,
	createTraceTables,
	hasPendingToolCallReports,
	pendingToolCallReports,
	RunRecorder,
	readTrace,
	type Sql,
} from "./trace";

const PAUSE_STOP = "The agent was paused, so the run stopped before its next model request.";
const BUDGET_STOP = "The run reached its cost limit, so it stopped before its next model request.";
const TOOL_CALL_REPORT_RETRY_SECONDS = 30;

interface ToolCallReportRetryPayload {
	after: string;
}

interface RuntimeEnv
	extends GatewaySettings,
		WorkersAiSettings,
		SandboxSettings,
		AiFiguresSettings {
	TARGET_RULE?: string;
	AGENTS_MAIL_ORIGIN?: string;
	REGISTRY: DurableObjectNamespace<RegistryDO>;
	CONVERSATIONS: DurableObjectNamespace<Agent<Cloudflare.Env>>;
	/** Each conversation's sandbox (`./sandbox.ts`), where the deployment offers them. */
	SANDBOX?: DurableObjectNamespace;
	/** The deployment's GitHub App, which opens the pull requests a sandbox's work goes into. */
	GITHUB_APP_ID?: string;
	GITHUB_APP_PRIVATE_KEY?: string;
}

/** What a conversation reaches of its sandbox over RPC. */
interface Sandbox
	extends CheckoutPort,
		PushPort,
		CheckPort,
		EnginePort,
		LocalServerPort,
		ChangesPort,
		ReviewPort {
	destroy(): Promise<void>;
	forgetKeys(): Promise<void>;
	markForForget(): Promise<void>;
}

// Filter only provider output. Tool arguments, tool results and input messages
// never enter this check. Drain the stream so the final usage still gets billed.
function guardWorkersAiText(invalid: () => void) {
	const pending = new Map<string, string>();
	let rejected = false;
	return new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
		transform(part, controller) {
			if (part.type === "text-delta" || part.type === "text-end") {
				if (!rejected) {
					const end = part.type === "text-end";
					const result = workersAiTextDelta(
						(pending.get(part.id) ?? "") + (end ? "" : part.delta),
						end,
					);
					if (result.pending) pending.set(part.id, result.pending);
					else pending.delete(part.id);
					if (result.invalid) {
						rejected = true;
						invalid();
					}
					if (result.text)
						controller.enqueue(
							end
								? { type: "text-delta", id: part.id, delta: result.text }
								: { ...part, delta: result.text },
						);
				}
				if (part.type === "text-delta") return;
			}
			controller.enqueue(part);
		},
	});
}

const TEXT_TOOL_ERROR =
	"Workers AI returned a tool call as text. The call was not executed. Try another model.";

const SEPARATOR = ":";

/** The longest a turn of an engine waits for its last requests' ends to be recorded. */
const METERED_WAIT_MS = 5_000;

/** A request whose report did not check out: it is recorded as failed, with nothing used. */
const UNREAD_REQUEST: MeteredRequest = {
	model: null,
	tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	finishReason: "error",
	firstTokenMs: null,
	gatewayLogId: null,
	error: null,
};

/** Most characters of a nested turn's answer that the model which asked for it reads. */
export const MAX_ANSWER = 50_000;

/** A turn that a turn of another conversation asks for over a team's edge. */
export interface NestedTurnRequest {
	text: string;
	via: TurnVia;
	parentTargets?: ParentTargets;
}

/** How a nested turn went: its run and answer (none for a report), or why it had none. */
export type NestedTurnOutcome =
	{ runId: string; answer: string | null } | { runId: string | null; error: string };

/** How a trigger's turn began: its run, or why it could not. */
export type { TriggerTurnOutcome };

/**
 * What a conversation reaches of another over RPC. Narrower than the class's own stub, whose type
 * TypeScript cannot work out from inside the class.
 */
interface NestedConversation {
	nestedTurn(request: NestedTurnRequest): Promise<NestedTurnOutcome>;
	stopNestedTurn(): Promise<void>;
	destroy(): Promise<void>;
}

/**
 * Why a conversation that took in a moving one restarts, as an error its caller may see in place
 * of the answer. It means the move into it ended.
 */
export const MOVED_IN = "moved in";

/** The name of a conversation's Durable Object: its workspace and its id. */
export function conversationName(workspaceId: string, conversationId: string): string {
	return `${workspaceId}${SEPARATOR}${conversationId}`;
}

/**
 * Destroys a conversation's object, for a caller outside it. The SDK empties the object's storage
 * and then aborts it, and on Cloudflare the abort can reach the caller before the answer, as an
 * error saying `destroyed`. That means it worked, so only another error is one.
 */
export async function destroyConversationObject(conversation: {
	destroy(): Promise<void>;
}): Promise<void> {
	try {
		await conversation.destroy();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message !== "destroyed") throw error;
	}
}

/**
 * One conversation with an agent run by Gateweave: its messages, kept in its own SQLite, and the
 * turns that answer them, streamed to every tab that has it open and resumed after a reconnect.
 *
 * It has no public route. The app's chat gateway reaches it with `getAgentByName`, and only after
 * checking that the caller is the member who started the conversation, so it trusts whoever
 * connects. Each turn asks the workspace's registry for the agent as it is now and for the key
 * of its provider, so an edit to the agent or a new key applies from the next message, and the
 * key lives only as long as the turn.
 *
 * Each turn that calls the model is a run. Its trace is kept here (`./trace.ts`) and its sum goes
 * to the registry when it ends. The agent's MCP servers are connected for each turn and closed
 * when it ends (`./tools.ts`).
 *
 * An agent with a sandbox also has tools that run commands and edit files on a Linux machine of
 * the conversation's own (`./sandbox.ts`), which goes when the conversation is deleted. With a
 * repository, the sandbox checks it out on a branch of the conversation's own, and
 * `open_pull_request` proposes the work from there (`./pull-requests.ts`).
 *
 * An agent whose engine is a vendor's coding agent, such as Claude Code, takes its turns
 * differently: the vendor's CLI runs in the sandbox with its own tools, and the turn passes on what
 * it does (`./engines.ts`). The rest of the turn's tools reach it as an MCP server that this
 * conversation answers (`./engine-tools.ts`).
 *
 * In a conversation with a team, the lead's turn also has the team's edges as tools
 * (`./edges.ts`). Taking one starts a nested turn in a new conversation of the same class, reached
 * over RPC alone (`nestedTurn`); it begins with the edge it came through, which the registry
 * checks, and never takes another message.
 *
 * A trigger's delivery starts a turn the same way, over RPC from the app's gateway
 * (`triggerTurn`), in a conversation the registry opened for that delivery alone.
 */
export class ConversationAgent extends AIChatAgent<Cloudflare.Env> {
	// The name holds the workspace's id, which the page has no use for.
	static override options = { sendIdentityOnConnect: false };

	#traceTables = false;
	#forgetting: Promise<MoveForgetResult> | undefined;
	/** The export of run traces under way, so two never send the same run at once. */
	#exporting: Promise<void> | null = null;
	/** The evidence retry under way, so two passes never write the same unit at once. */
	#enforcingEvidence: Promise<void> | null = null;
	/** Serializes the external writes of one pull request head's evidence in this object. */
	#evidenceDelivery = new CheckEvidenceDelivery();
	/** The turn `nestedTurn` or `triggerTurn` began, which the next `onChatMessage` takes up. */
	#begun: (ConversationTurn & Pick<NestedTurnRequest, "parentTargets">) | null = null;
	/** Stops the nested turn under way, when the turn or the flow waiting for it stops. */
	#stopNested: AbortController | null = null;
	/** Why the turn under way failed, in the app's words; null while it has not. */
	#failure: string | null = null;
	/**
	 * The turn an engine is running, which its sandbox reaches with the token: its tools, if it has
	 * any, and its run, where its requests for the model are recorded as they leave the sandbox,
	 * with the steps of those still under way.
	 */
	#engineTurnState: {
		agentId: string;
		stopReason: string | null;
		costMicros: number | null;
		token: string;
		tools: ToolSet | null;
		signal: AbortSignal;
		run: RunRecorder;
		requests: Set<number>;
		stop: () => void;
	} | null = null;

	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		// A freeze that lapsed ends here; one under way holds (`move.ts` in the registry package).
		moveStateAtStart(ctx.storage, Date.now());
		// AIChatAgent takes chat messages in the onMessage its constructor sets, so the session is
		// checked in front of that, for every message a socket sends.
		const take = this.onMessage;
		this.onMessage = async (connection, message) => {
			if (await this.#sessionEnded(connection)) return;
			return take(connection, message);
		};
		if (forgottenMove(ctx.storage)) {
			void ctx.blockConcurrencyWhile(async () => {
				// Cold RPCs start the SDK before entering our methods. Let it finish using its
				// empty tables before erasing them, while no request can reach the conversation.
				await this.lifecycle.start();
				await this.lifecycle.disableAlarms();
				clearForgottenStartup(ctx.storage);
			});
		}
	}

	/**
	 * A socket opens only through the app's gateway, which checked the session and says which it
	 * was. The gateway is not asked again, so the socket keeps the session, to stop taking messages
	 * once it ends rather than go on with someone's authority after they signed out.
	 */
	override async onConnect(connection: Connection, ctx: ConnectionContext): Promise<void> {
		const session = sessionOpening(ctx.request);
		if (!session) {
			connection.close(SESSION_ENDED, "Session ended");
			return;
		}
		connection.setState({ session });
		return super.onConnect(connection, ctx);
	}

	/**
	 * Whether the session a socket opened with still holds, for this workspace. Here, until it runs
	 * out; the app also asks its database, where signing out, revoking it and the provider's logout
	 * delete it, and leaving the workspace ends the membership.
	 */
	protected async sessionHolds(session: ChatSession, _workspaceId: string): Promise<boolean> {
		return session.expiresAt > Date.now();
	}

	protected async memberEmails(_workspaceId: string): Promise<string[]> {
		return [];
	}

	/**
	 * The model a turn of an agent run by Gateweave calls: the agent's provider, with the key the
	 * registry opened, through the gateway when there is one. The app's public demo puts a scripted
	 * stand-in here, which its registry allows by opening no key (`standInTurns`).
	 */
	protected modelFor(agent: AgentSnapshot, key: string | null, metadata: GatewayMetadata) {
		return languageModel(agent, key, this.env as unknown as RuntimeEnv, metadata);
	}

	/** Only an app with matching staging settings may supply a model for a verified release. */
	protected scriptedReleaseModelFor(_scope: ReleasePilotScope): LanguageModelV4 | null {
		return null;
	}

	async #sessionEnded(connection: Connection): Promise<boolean> {
		const session = (connection.state as { session?: ChatSession } | null)?.session;
		if (session && (await this.sessionHolds(session, this.#parties().workspaceId))) return false;
		connection.close(SESSION_ENDED, "Session ended");
		return true;
	}

	/**
	 * A restart mid-turn: the SDK would take the turn up again. A person's chat does; a turn for
	 * a trigger, a failed check or a team's edge is not run again, as its tools may have done
	 * something outside already (a mail, a comment) that cannot be known from here. Its run ends
	 * as interrupted, cut off by the restart (`closeInterruptedRuns`), and nothing is repeated.
	 */
	protected override async onChatRecovery(
		ctx: ChatRecoveryContext,
	): Promise<ChatRecoveryOptions | void> {
		if (!goesOnAfterRestart(this.messages)) return { continue: false };
		return super.onChatRecovery(ctx);
	}

	override async onStart(): Promise<void> {
		// A conversation moving away, gone away or half copied in keeps its runs and outbox as they are.
		if (moveStateNow(this.ctx.storage, Date.now()) !== null) return;
		// The evidence outbox is durable, so a restart may be the first thing to notice a write
		// that the last object did not even fail yet.
		this.ctx.waitUntil(this.enforceCheckEvidence());
		// A restart cut these runs short: they will not end on their own.
		const interrupted = closeInterruptedRuns(this.#sql);
		if (interrupted.length > 0) {
			const { registry } = this.#parties();
			await Promise.all(
				interrupted.map(({ runId, finish }) => this.#report(registry, runId, finish)),
			);
		}
		await this.retryRunReports();
		await this.retryToolCallReports();
	}

	/**
	 * Sockets and requests get nowhere while a move has the conversation, or once it moved away:
	 * they come back to wherever the app sends them by then.
	 */
	override async fetch(request: Request): Promise<Response> {
		if (this.#away()) {
			return new Response(MOVING_MESSAGE, { status: 503, headers: { "retry-after": "30" } });
		}
		return super.fetch(request);
	}

	/** The SDK's alarm, which waits for a move under way and never runs once the conversation moved. */
	override async alarm(): Promise<void> {
		const moving = moveStateNow(this.ctx.storage, Date.now());
		if (moving === "sealed" || moving === "importing") return;
		if (moving === "frozen") {
			// One that died lets the freeze lapse, and the work resumes then.
			const until = freezeEnds(this.ctx.storage);
			if (until !== null) await this.ctx.storage.setAlarm(until);
			return;
		}
		thaw(this.ctx.storage);
		return super.alarm();
	}

	/** Whether a move has the conversation now. A freeze that lapsed ends here. */
	#away(): boolean {
		const moving = moveStateNow(this.ctx.storage, Date.now());
		if (moving !== null) return true;
		thaw(this.ctx.storage);
		return false;
	}

	// RPC for moving the workspace's objects somewhere else (`move.ts` in the registry package).
	// The app's daily run uses these, and account erasure can forget a sealed conversation.

	/**
	 * Freezes the conversation for a move to `to` and says what it holds, or that it moved before.
	 * Its sockets close, and tabs reconnect to wherever the app sends them by then.
	 */
	async moveOut(token: string, to: string): Promise<MoveOut> {
		const out = await freezeForMove(this.ctx.storage, token, to, Date.now());
		if (!out.frozen) return out;
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.close(1012, "Conversation moving");
			} catch {
				// Already closing.
			}
		}
		// The alarm's work waits for the move. If the move dies, the alarm ends the freeze.
		const until = freezeEnds(this.ctx.storage);
		if (until !== null) await this.ctx.storage.setAlarm(until);
		return out;
	}

	/** The next page of the frozen conversation's rows. */
	moveRead(token: string, cursor: MoveCursor, chars?: number): MovePage {
		return readForMove(this.ctx.storage, token, cursor, Date.now(), chars);
	}

	/** The next page of the frozen conversation's key-value pairs, the SDK's among them. */
	moveReadKeys(token: string, after: string | null): MoveKeys {
		return readKeysForMove(this.ctx.storage, token, after, Date.now());
	}

	/**
	 * Seals the conversation, whose copy holds it from now on. Its tables take writes again, so
	 * that the SDK can still start it, to be destroyed; nothing reaches it to write.
	 */
	async moveSeal(token: string | null, to: string): Promise<void> {
		await sealForMove(this.ctx.storage, token, to, Date.now(), { keepBlocks: false });
	}

	async moveForget(): Promise<MoveForgetResult> {
		if (this.#forgetting) {
			const result = await this.#forgetting;
			return result === "forgotten" ? "already" : result;
		}
		this.#forgetting = forgetSealed(
			this.ctx.storage,
			Date.now(),
			async () => {
				const sandbox = this.#sandbox();
				if (sandbox) {
					await sandbox.markForForget();
					await sandbox.forgetKeys();
				}
				// The SDK's destroy would also erase the seal and abort this instance.
				await this.lifecycle.disableAlarms();
				await this.lifecycle.dispose();
				for (const socket of this.ctx.getWebSockets()) {
					try {
						socket.close(1012, "Conversation moved");
					} catch {
						// Already closing.
					}
				}
			},
			{
				keys: [
					// Starting a cold SDK records schema bookkeeping even when a previous destroy left no data.
					"cf_agents:mcp_schema_version",
					"cf_agents:queue_schema_version",
					"cf_agents:schedules_schema_version",
					"cf_agents:schema_version",
					"cf_agents:schema_versions",
					"cf_agents:sessions_schema_version",
					"cf_agents:state_schema_version",
					"cf_agents:streams_schema_version",
					"cf_agents:tasks_schema_version",
				],
			},
		);
		try {
			const result = await this.#forgetting;
			if (result === "forgotten") this.messages = [];
			return result;
		} finally {
			this.#forgetting = undefined;
		}
	}

	/** Ends the freeze of a move that gave up, so the conversation works where it is. */
	async moveThaw(token: string): Promise<Thawed> {
		const thawed = thawAfterMove(this.ctx.storage, token);
		// Its alarm was moved to the freeze's end; the SDK plans the next from its queue.
		if (thawed === "thawed") await this.ctx.storage.setAlarm(Date.now());
		return thawed;
	}

	/** Empties this conversation, if it holds none, to take the rows of a move. */
	async moveIn(token: string, manifest: MoveManifest): Promise<void> {
		// This copy must stay sealed until any old sandbox erasure is done.
		if (this.#forgetting) await this.#forgetting;
		const tables = new Set(
			this.ctx.storage.sql
				.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
				.toArray()
				.map((row) => row.name),
		);
		const fresh = ["cf_ai_chat_agent_messages", "trace_runs"].every(
			(table) =>
				!tables.has(table) ||
				this.ctx.storage.sql.exec(`SELECT 1 FROM ${table} LIMIT 1`).toArray().length === 0,
		);
		if (!mayImport(this.ctx.storage, fresh)) {
			throw new Error("This conversation holds one, so it can't take another's rows.");
		}
		await beginImport(this.ctx.storage, token, manifest);
	}

	/** Writes a page of the moving conversation's rows. */
	moveWrite(token: string, page: MoveRows[]): void {
		writeForMove(this.ctx.storage, token, page);
	}

	/** Writes a page of the moving conversation's key-value pairs. */
	moveWriteKeys(token: string, entries: [string, unknown][]): void {
		writeKeysForMove(this.ctx.storage, token, entries);
	}

	/** Checks the copy against what the conversation held. */
	moveCheck(token: string, manifest: MoveManifest): void {
		checkCopy(this.ctx.storage, token, manifest);
	}

	/** A hash of each table's rows and of the key-value pairs, for a move's two ends to compare. */
	moveDigest(): Promise<Record<string, string>> {
		return digestForMove(this.ctx.storage);
	}

	/** Ends a move into this conversation, which holds it from now on. */
	async moveStart(from: string): Promise<void> {
		await endImport(this.ctx.storage, from, Date.now());
	}

	/**
	 * Restarts this conversation after its move has committed: what the SDK read into memory as it
	 * started was of the empty object this was. The restart reaches the caller as an error saying
	 * {@link MOVED_IN}, which means it worked.
	 */
	async moveRestart(): Promise<void> {
		if (movedFrom(this.ctx.storage) === null) {
			throw new Error("This object doesn't hold a workspace that moved.");
		}
		this.ctx.abort(MOVED_IN);
	}

	/**
	 * Reads for Gateweave Backup, run together and rolled back (the registry's `backup.ts`). The
	 * app's Backup entrypoint calls it only for a conversation the registry lists.
	 */
	backupRead(statements: unknown): BackupRow[][] {
		return readForBackup(this.ctx.storage, statements);
	}

	/** A run's trace, for the app's Runs page; none when this conversation has no such run. */
	runTrace(runId: string): RunSpan[] {
		if (forgottenMove(this.ctx.storage)) return [];
		if (typeof runId !== "string" || runId.length > 64) return [];
		return readTrace(this.#sql, runId);
	}

	/**
	 * The answer a run gave, for an MCP client's get_run: the text of the reply whose
	 * run part names it. Null when the run has no reply here yet, or never will.
	 */
	runAnswer(runId: string): string | null {
		if (typeof runId !== "string" || runId.length > 64) return null;
		for (const message of this.messages) {
			if (message.role !== "assistant") continue;
			let own = false;
			const texts: string[] = [];
			for (const part of message.parts) {
				if (part.type === RUN_PART) {
					const data = (part as { data?: unknown }).data;
					if (
						typeof data === "object" &&
						data !== null &&
						(data as { runId?: unknown }).runId === runId
					) {
						own = true;
					}
					continue;
				}
				if (part.type === "text") texts.push(part.text);
			}
			if (own) return texts.join("\n");
		}
		return null;
	}

	/**
	 * Takes the one turn this conversation exists for, which a turn of another conversation asked
	 * for over a team's edge. The registry checks the edge and begins the turn; then a delegate or
	 * an ask waits for the answer, and a report only for the start.
	 */
	async nestedTurn({ text, via, parentTargets }: NestedTurnRequest): Promise<NestedTurnOutcome> {
		const { conversationId, registry } = this.#parties();
		const turn = await registry.beginTurn(conversationId, text, via);
		if ("status" in turn) return { runId: null, error: turn.message };
		this.#begun = { ...turn, parentTargets };
		const stop = new AbortController();
		this.#stopNested = stop;
		const message: UIMessage = {
			id: crypto.randomUUID(),
			role: "user",
			metadata: { source: "edge" },
			parts: [{ type: "text", text }],
		};
		const done = this.saveMessages((messages) => [...messages, message], { signal: stop.signal });
		if (via.kind === "report") {
			// Nobody waits for it, so the conversation stays awake until it ends.
			this.keepAliveWhile(() => done).catch((error: unknown) =>
				console.error("A reported turn failed", failureForLogs(error)),
			);
			return { runId: turn.runId, answer: null };
		}
		const result = await done;
		if (this.#failure !== null) return { runId: turn.runId, error: this.#failure };
		if (result.status === "aborted") return { runId: turn.runId, error: "The turn was stopped" };
		if (result.status !== "completed") {
			return { runId: turn.runId, error: `${turn.agent.name} could not finish its answer` };
		}
		return { runId: turn.runId, answer: answerOf(this.messages, turn.agent.name) };
	}

	/**
	 * This conversation's messages up to a run's model request `step`, as JSON, for a replay of the
	 * run in a conversation of its own (`./replay.ts`). Null when the run is not this conversation's,
	 * or began before runs remembered their message. The app checks first that the caller may.
	 */
	replaySource(runId: string, step: number): string | null {
		if (typeof runId !== "string" || !Number.isInteger(step) || step < 0) return null;
		const messageId = runMessageOf(this.#sql, runId);
		if (messageId === null) return null;
		const history = replayHistory(this.messages, messageId, step);
		return history ? JSON.stringify(history) : null;
	}

	/**
	 * Takes the first turn of a replay: this new conversation gets `history`, the JSON of the replayed
	 * conversation's messages up to the step (`replaySource`), and the agent answers from there. The
	 * registry begins the run, which it links to the run replayed. Nobody waits for the answer.
	 */
	async replayTurn(history: string): Promise<TriggerTurnOutcome> {
		const { conversationId, registry } = this.#parties();
		if (this.messages.length > 0) {
			return { runId: null, error: "This conversation has begun already" };
		}
		const messages = JSON.parse(history) as UIMessage[];
		const turn = await registry.beginTurn(conversationId, lastUserText(messages));
		if ("status" in turn) return { runId: null, error: turn.message };
		this.#begun = turn;
		const done = this.saveMessages(() => messages);
		this.keepAliveWhile(() => done).catch((error: unknown) =>
			console.error("A replay's turn failed", failureForLogs(error)),
		);
		return { runId: turn.runId };
	}

	/** Stops the nested turn or the outside task's turn under way. */
	stopNestedTurn(): void {
		this.#stopNested?.abort();
	}

	/**
	 * Takes the one turn a trigger's delivery opened this conversation for, with the trigger's
	 * message. The registry checks the conversation and begins the run. Nobody waits for the
	 * answer, so the conversation stays awake until the turn ends.
	 *
	 * `runs` is where the app shows the workspace's runs, such as `https://…/acme/runs/`. The run
	 * has a page only once it began, so the agent is told it after the trigger's message, to link
	 * where it reports, such as an issue it comments on.
	 */
	async triggerTurn(
		text: string,
		runs: string | null = null,
		attemptId?: string,
	): Promise<TriggerTurnOutcome> {
		const { conversationId, registry } = this.#parties();
		const turn = await registry.beginTriggerTurn(conversationId, text, attemptId);
		if ("status" in turn) return { runId: null, error: turn.message };
		this.#begun = turn;
		const told =
			typeof runs === "string"
				? `${text}

${runPageNote(runs, turn.runId)}`
				: text;
		const message: UIMessage = {
			id: crypto.randomUUID(),
			role: "user",
			// The marker is for the pages: they show a trigger's message as an event, not as
			// something a person wrote. Models never see message metadata.
			metadata: TRIGGER_MESSAGE_METADATA,
			parts: [{ type: "text", text: told }],
		};
		const done = this.saveMessages((messages) => [...messages, message]);
		this.keepAliveWhile(() => done).catch((error: unknown) =>
			console.error("A trigger's turn failed", failureForLogs(error)),
		);
		return { runId: turn.runId };
	}

	/**
	 * Takes a turn for a failed check on this conversation's pull request (the registry's
	 * `beginCheckTurn` decides). The message is shown as an event and counts as text from
	 * outside. Nobody waits for the answer.
	 */
	async checkTurn(receiptId: string, attemptId: string, text: string): Promise<TriggerTurnOutcome> {
		const { conversationId, registry } = this.#parties();
		const turn = await registry.beginCheckTurn(conversationId, receiptId, attemptId, text);
		if ("status" in turn) return { runId: null, error: turn.message };
		const message: UIMessage = {
			id: crypto.randomUUID(),
			role: "user",
			metadata: TRIGGER_MESSAGE_METADATA,
			parts: [{ type: "text", text }],
		};
		// This conversation may be a person's, with a message of theirs waiting: the turn is
		// handed over only when this one's place in the queue comes, so theirs cannot take it.
		const done = this.saveMessages((messages) => {
			this.#begun = turn;
			return [...messages, message];
		});
		this.keepAliveWhile(() => done).catch((error: unknown) =>
			console.error("A failed check's turn failed", failureForLogs(error)),
		);
		return { runId: turn.runId };
	}

	/**
	 * Takes the one turn a review's delivery opened this conversation for. The registry says which
	 * pull request, at which head, in which repository; the pull request and its diff are read from
	 * GitHub, and the turn's message is made of them alone (`prepareReview`). A pull request that is
	 * closed, whose head moved, or whose diff is too large ends the review as skipped, and no run
	 * begins. Nobody waits for the answer, so the conversation stays awake until the turn ends.
	 */
	async reviewTurn(attemptId?: string, runs: string | null = null): Promise<TriggerTurnOutcome> {
		const { conversationId, registry } = this.#parties();
		const delivery = await registry.reviewDelivery(conversationId, attemptId);
		if (!delivery) return { runId: null, error: "This review has had its run already" };
		const source = this.reviewSource(delivery.repository);
		if (!source) {
			return {
				runId: null,
				error: "GitHub is not set up on this server, so nothing can be reviewed",
			};
		}
		let prepared: Awaited<ReturnType<typeof prepareReview>>;
		try {
			prepared = await prepareReview(source, delivery);
		} catch (error) {
			console.error("A pull request to review was not read", failureForLogs(error));
			return { runId: null, error: "The pull request could not be read from GitHub" };
		}
		if ("skipped" in prepared) {
			await registry.skipReviewOf(conversationId, prepared.skipped);
			return { runId: null, error: prepared.skipped };
		}
		const turn = await registry.beginReviewTurn(conversationId, prepared.message, attemptId);
		if ("status" in turn) return { runId: null, error: turn.message };
		// The registry named the pull request and the head; GitHub says what it is based on and
		// whether it is a draft, which the review reads and checks its findings against.
		this.#begun = {
			...turn,
			review: {
				number: delivery.number,
				head: delivery.head,
				...turn.review,
				base: prepared.base,
				diff: prepared.diff,
				draft: prepared.draft,
				draftReason: delivery.draftReason,
				runsPage: turn.runId ? runPage(runs, turn.runId) : null,
			},
		};
		const message: UIMessage = {
			id: crypto.randomUUID(),
			role: "user",
			// A review's message is the registry's delivery, not something a person wrote.
			metadata: TRIGGER_MESSAGE_METADATA,
			parts: [{ type: "text", text: prepared.message }],
		};
		const done = this.saveMessages((messages) => [...messages, message]);
		this.keepAliveWhile(() => done).catch((error: unknown) =>
			console.error("A review's turn failed", failureForLogs(error)),
		);
		return { runId: turn.runId };
	}

	/**
	 * Where a review reads its pull request from: GitHub through the workspace's app. A test may
	 * answer for it.
	 */
	protected reviewSource(repository: SandboxRepository): ReviewSource | null {
		const env = this.env as unknown as RuntimeEnv;
		const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = env;
		if (!appId || !privateKey) return null;
		return gitHubReviewSource(sharedApp({ appId, privateKey }), repository);
	}

	/**
	 * Takes the one turn an outside task's admission opened this conversation for, with the task
	 * as its message. The registry checks the conversation and begins the run. Nobody
	 * waits for the answer, so the conversation stays awake until the turn ends.
	 */
	async outsideTurn(text: string): Promise<TriggerTurnOutcome> {
		const { conversationId, registry } = this.#parties();
		const stop = new AbortController();
		this.#stopNested = stop;
		const turn = await registry.beginOutsideTurn(conversationId, text);
		if ("status" in turn) return { runId: null, error: turn.message };
		if (stop.signal.aborted) {
			// Stopped in the moment its run began: nothing would end that run, as no turn follows.
			const finish = new RunRecorder(this.#sql, turn.runId, turn.agent).finish("stopped", null);
			if (finish) await this.#report(registry, turn.runId, finish, turn.agent.provider);
			return { runId: turn.runId };
		}
		this.#begun = turn;
		const message: UIMessage = {
			id: crypto.randomUUID(),
			role: "user",
			// The marker is for the pages: they show an MCP client's task as an event, not as
			// something the person typed. Models never see message metadata.
			metadata: OUTSIDE_TASK_MESSAGE_METADATA,
			parts: [{ type: "text", text }],
		};
		const done = this.saveMessages((messages) => [...messages, message], { signal: stop.signal });
		this.keepAliveWhile(() => done).catch((error: unknown) =>
			console.error("An outside task's turn failed", failureForLogs(error)),
		);
		return { runId: turn.runId };
	}

	/**
	 * Answers an engine's requests to Gateweave's tools, which `SandboxOutbound` hands on from the
	 * conversation's sandbox while a turn runs. A request without the turn's token finds nothing,
	 * as does any once the turn has ended.
	 */
	async engineTools(token: string, request: Request): Promise<Response> {
		const turn = this.#engineTurnFor(token);
		if (!turn?.tools) return new Response(null, { status: 404 });
		return serveEngineTools(turn.tools, request, turn.signal);
	}

	/** Whether the run's metered model cost has reached the ceiling it reserved. */
	#costReached(runId: string, costMicros: number | null | undefined): boolean {
		if (costMicros === null || costMicros === undefined) return false;
		let cost = 0;
		for (const span of readTrace(this.#sql, runId)) {
			if (span.kind === "model") cost += span.cost ?? 0;
		}
		return cost >= costMicros;
	}

	async engineRequestPause(token: string): Promise<{ reason: string; step: number } | null> {
		const turn = this.#engineTurnFor(token);
		if (!turn) return null;
		if (!turn.stopReason && (await this.#parties().registry.agentPause(turn.agentId))) {
			turn.stopReason = PAUSE_STOP;
		}
		if (!turn.stopReason && this.#costReached(turn.run.runId, turn.costMicros)) {
			turn.stopReason = BUDGET_STOP;
		}
		if (!turn.stopReason) return null;
		// Start the refusal's span in the same RPC that reports the stop. A startup retry may stop
		// the engine as soon as this answer leaves, before a second RPC could join the span.
		const step = turn.run.meteredStarted();
		turn.requests.add(step);
		turn.stop();
		return { reason: turn.stopReason, step };
	}

	/**
	 * A request of the engine's for the model left the sandbox (`SandboxOutbound`, `./meter.ts`):
	 * its span starts. Returns its step, or null without the turn's token or once the turn ended.
	 */
	engineRequestStarted(token: string): number | null {
		const turn = this.#engineTurnFor(token);
		if (!turn) return null;
		const step = turn.run.meteredStarted();
		turn.requests.add(step);
		// The pause is noticed before this refusal is metered. Stop only once its span is
		// in `requests`, or the turn's cleanup could drop this state before the trace has it.
		if (turn.stopReason) turn.stop();
		return step;
	}

	/** A request `engineRequestStarted` began has ended, with what its answer reported. */
	engineRequestEnded(token: string, step: number, request: MeteredRequest): void {
		const turn = this.#engineTurnFor(token);
		if (!turn?.requests.has(step)) return;
		const checked = v.safeParse(meteredRequest, request);
		turn.requests.delete(step);
		turn.run.meteredEnded(
			step,
			checked.success
				? checked.output
				: { ...UNREAD_REQUEST, error: "What the answer reported could not be read." },
		);
	}

	#engineTurnFor(token: string) {
		const turn = this.#engineTurnState;
		return turn && typeof token === "string" && token === turn.token ? turn : null;
	}

	/**
	 * Waits, a while at most, for the turn's requests that left the sandbox to be recorded: the
	 * engine can end its turn a moment before the Worker reports its last request's end.
	 */
	async #meteredRequests(requests: Set<number>): Promise<void> {
		const until = Date.now() + METERED_WAIT_MS;
		while (requests.size > 0 && Date.now() < until) {
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}

	/**
	 * The conversation's messages as JSON, for an owner or admin reading a trigger's run: no person
	 * had that conversation, so nobody opens it in Chat. JSON, since what their tools took and gave
	 * back can be anything, which RPC's types do not carry.
	 */
	transcript(): string {
		return JSON.stringify(this.messages);
	}

	override async onChatMessage(
		_onFinish: unknown,
		options?: OnChatMessageOptions,
	): Promise<Response> {
		const { workspaceId, conversationId, registry } = this.#parties();
		const begun = this.#begun;
		this.#begun = null;
		this.#failure = null;
		const turn = begun ?? (await registry.beginTurn(conversationId, lastUserText(this.messages)));
		if ("status" in turn) return failed(turn.message);
		// Keep the transcript but omit the replay source even for older web servers.
		if (turn.scriptedRelease) return this.#scriptedReleaseTurn(turn, options?.abortSignal);
		const { agent, key, repository, runId, caseRun } = turn;
		// A case run has the sandbox's tools alone, whatever else the turn holds: nothing that
		// writes outside the sandbox is connected, let alone offered.
		const mcpServers = caseRun ? [] : turn.mcpServers;
		const edges = caseRun ? [] : turn.edges;
		// Only a person's chat draws parts: a nested turn's answer goes to a model, and a trigger's
		// may go onto a card, where the block would stand as code.
		const partsNote = begun ? null : CHAT_PARTS_NOTE;
		recordRunMessage(this.#sql, runId, this.messages);
		const sandbox = turn.sandbox ? this.#sandbox() : null;
		const branch = conversationBranch(conversationId);
		const run = new RunRecorder(this.#sql, runId, agent);
		const members = () =>
			this.memberEmails(workspaceId).catch((error: unknown) => {
				console.error("Could not read workspace member destinations", failureForLogs(error));
				return [];
			});
		startTargetRule(
			run.targets,
			turn,
			this.messages,
			members,
			(this.env as unknown as RuntimeEnv).TARGET_RULE,
			begun?.parentTargets,
		);
		if (caseRun && (agent.engine !== "gateweave" || !sandbox || !repository)) {
			const message = "A case runs on Gateweave's own engine, in a sandbox with its repository.";
			const finish = run.finish("failed", message);
			if (finish) await this.#report(registry, runId, finish, agent.provider);
			return failed(message);
		}
		if (agent.engine !== "gateweave") {
			return this.#engineTurn(agent.engine, turn, run, partsNote, options?.abortSignal);
		}
		// The reply's stream opens before the turn's slow parts — connecting the servers, the
		// repository's checkout on the first tool call, the model's first token — so the chat can
		// say what it is doing instead of "thinking…". Progress parts are transient:
		// the conversation never stores them.
		const stream = createUIMessageStream({
			execute: async ({ writer }) => {
				writer.write({ type: "start" });
				// The reply's run, so the chat can sum up what it used and link to its page.
				writer.write({ type: RUN_PART, data: { runId } });
				let shown: string | null = null;
				const progress = (label: string | null) => {
					if (label === shown) return;
					shown = label;
					writer.write({ type: TURN_PROGRESS_PART, data: { label }, transient: true });
				};
				let toolbox: Awaited<ReturnType<typeof connectTools>> | null = null;
				// Why the turn failed, where that is the server's to repair.
				let fault: ReturnType<typeof serverFaultOf> = null;
				const noteFault = (error: unknown) => {
					fault ??= serverFaultOf(agent.provider, error);
				};
				const end = async (
					status: "succeeded" | "failed" | "stopped" | "step-limit",
					error: string | null = null,
				) => {
					if (error !== null) this.#failure = error;
					await toolbox?.close();
					const finish = run.finish(status, error);
					if (!finish) return;
					if (status === "failed") {
						console.error("A run failed", { runId, fault: fault ?? "other" });
					}
					await this.#report(
						registry,
						runId,
						status === "failed" && fault !== null ? { ...finish, fault } : finish,
						agent.provider,
					);
				};
				try {
					if (
						turn.mailDrafts &&
						(edges.length > 0 ||
							!isMailDraftConnection(
								mcpServers,
								(this.env as unknown as RuntimeEnv).AGENTS_MAIL_ORIGIN,
							))
					) {
						const message = "Mail drafts need only the configured Mail connection.";
						writer.write({ type: "error", errorText: message });
						await end("failed", message);
						return;
					}
					if (mcpServers.length > 0) progress("Connecting tools");
					toolbox = await connectTools(
						mcpServers,
						run,
						options?.abortSignal,
						sandbox,
						this.#oauth(registry),
						turn.mailDrafts,
						this.#toolObserver(registry),
						{
							rules: turn.toolRules,
							agentId: agent.agentId,
							consume: this.#toolLimiter(registry),
						},
					);
					if (turn.mailDrafts && Object.keys(toolbox.tools).length !== 2) {
						const message = "Mail drafts need a connection with the exact draft-replies grant.";
						writer.write({ type: "error", errorText: message });
						await end("failed", message);
						return;
					}
					progress(null);
					// A review checks the pull request's head out before the model sees anything, so a
					// head that is gone ends the review as skipped and not as a turn that failed.
					const review = turn.review && sandbox && repository ? turn.review : null;
					if (review && sandbox && repository) {
						progress("Checking out the pull request");
						const result = await sandbox
							.checkout(repository, branch, { number: review.number, head: review.head })
							.catch((error: unknown): { error: string; gone?: true } => {
								console.error("A review's checkout failed", failureForLogs(error));
								return { error: "The pull request's head could not be checked out." };
							});
						progress(null);
						if ("error" in result) {
							if (result.gone) {
								await registry
									.skipReviewOf(conversationId, REVIEW_SKIPPED.headGone)
									.catch(() => {});
							}
							writer.write({ type: "error", errorText: result.error });
							await end("failed", result.error);
							return;
						}
					}
					// A case run starts on its own commit, checked out before the model sees anything. A
					// commit GitHub dropped stops the run: the case did not run, so it did not fail.
					if (caseRun && sandbox && repository) {
						progress("Checking out the case's commit");
						const result = await sandbox
							.checkout(repository, branch, undefined, false, caseRun.commit)
							.catch((error: unknown): { error: string; gone?: true } => {
								console.error("A case's checkout failed", failureForLogs(error));
								return { error: "The case's commit could not be checked out." };
							});
						progress(null);
						if ("error" in result) {
							const why = result.gone
								? "The case's commit is no longer on GitHub, so the case did not run."
								: result.error;
							writer.write({ type: "error", errorText: why });
							await end(result.gone ? "stopped" : "failed", why);
							return;
						}
						await this.#startingRevisionRecorder(registry, runId, repository, mcpServers, {
							toolPolicy: EVALUATION_TOOL_POLICY,
							runnerPolicy: EVALUATION_RUNNER_POLICY,
						})?.(caseRun.commit);
					}
					// What the turn changes in the checkout, summed under the reply. The
					// checkout is lazy here, so its state is noted as the first tool call starts,
					// before that call can change anything. Concurrent tools share the one capture:
					// a tool that starts while it is still running waits for it, so its change
					// cannot slip into the base.
					let changesFrom: string | null = null;
					let capture: Promise<void> | null = null;
					const captureChangesBase = (): Promise<void> => {
						if (sandbox === null) return Promise.resolve();
						capture ??= (async () => {
							changesFrom = await sandbox.changesBase().catch(() => null);
						})();
						return capture;
					};
					// Whether a sandbox tool ran this turn: only then is there a checkout whose
					// changes are summed, and only then may the fallback below ask for its base.
					let sandboxTouched = false;
					// A case run is checked out already, and its tools are not wrapped below.
					if (caseRun) {
						sandboxTouched = true;
						await captureChangesBase();
					}
					const checkedOut =
						sandbox && repository && !review && !caseRun
							? withCheckout(sandbox, repository, branch, {
									onWait: (waiting) => progress(waiting ? "Checking out the repository" : null),
									onStartingRevision: this.#startingRevisionRecorder(
										registry,
										runId,
										repository,
										mcpServers,
										run.targets.mode === "log"
											? {
													toolPolicy: EVALUATION_TOOL_POLICY,
													runnerPolicy: EVALUATION_RUNNER_POLICY,
												}
											: undefined,
									),
									onSettled: async () => {
										sandboxTouched = true;
										await captureChangesBase();
									},
								})
							: null;
					const filesOnly = turn.files === true && !review;
					const uncheckedFiles = filesOnly && repository ? this.#fileStore() : null;
					const checkedFiles =
						uncheckedFiles && repository
							? withFileCheckout(uncheckedFiles, repository, branch, (waiting) =>
									progress(waiting ? "Reading the repository" : null),
								)
							: null;
					const github = repository && !review && !caseRun ? this.#pullRequests(repository) : null;
					const evidence =
						repository && github ? this.#checkEvidenceRetry(registry, repository, github) : null;
					// A server's tools are named `<server>__<tool>`, so the sandbox's never clash with
					// them. An edge is named after a member of the team, so it wins over any tool of
					// that name.
					const offered = {
						...toolbox.tools,
						...(checkedFiles ? deletingFileTools(checkedFiles, run) : {}),
						...(sandbox
							? sandboxTools(checkedOut ?? sandbox, run, sandboxIdleMinutes(this.env))
							: {}),
						...(sandbox && checkedOut && repository && evidence
							? pullRequestTools({
									sandbox,
									checks: this.#checks(registry, repository, sandbox),
									ready: checkedOut.ready,
									github: evidence.github,
									repository,
									branch,
									agentName: agent.name,
									model: disclosureModel(agent.model, agent.engine),
									author: this.#commitAuthor(agent.name, repository),
									record: (outcome) => this.#recordPullRequest(registry, runId, outcome),
									recordCheckEvidence: evidence.recordCheckEvidence,
									runId,
									memory: this.#pullRequestMemory(),
									run,
								})
							: {}),
						...(checkedFiles && repository && evidence
							? pullRequestTools({
									sandbox: checkedFiles,
									checks: {
										commands: () => registry.repositoryChecks(repository.externalId),
										sandbox: null,
									},
									ready: checkedFiles.ready,
									github: evidence.github,
									repository,
									branch,
									agentName: agent.name,
									model: disclosureModel(agent.model, agent.engine),
									author: this.#commitAuthor(agent.name, repository),
									record: (outcome) => this.#recordPullRequest(registry, runId, outcome),
									recordCheckEvidence: evidence.recordCheckEvidence,
									runId,
									memory: this.#pullRequestMemory(),
									run,
								})
							: {}),
						// A review has the sandbox's tools and `submit_review`, and nothing else.
						...(review && sandbox && repository
							? reviewTools({
									sandbox,
									// The commit the diff the model read was made against, not a branch that may move.
									base: review.base ?? `origin/${repository.defaultBranch}`,
									// The text the model read: the findings are checked against it, not a second diff.
									diff: review.diff,
									head: review.head,
									run,
									record: (outcome) =>
										this.#recordReview(registry, runId, outcome, {
											repository,
											review,
											agentName: agent.name,
										}),
									summarize: (outcome) =>
										reviewSummary({
											...reviewCountsOf(outcome),
											draft: review.draft === true,
											draftReason: review.draftReason ?? null,
										}),
								})
							: {}),
						// The registry reads who asks, and what started the run, from the run itself.
						...(turn.memory
							? memoryTools(
									{
										remember: (input) => registry.rememberInRun(runId, input),
										recall: (input) => registry.recallInRun(runId, input),
										forget: (id) => registry.forgetInRun(runId, id),
									},
									run,
								)
							: {}),
						...edgeTools(run, edges, (edge, text, { toolCallId, span }, signal) =>
							this.#takeEdge(run, span, edge, text, signal, (runId) =>
								writer.write({ type: EDGE_PART, data: { toolCallId, runId } }),
							),
						),
					};
					const tools =
						caseRun && sandbox ? sandboxTools(sandbox, run, sandboxIdleMinutes(this.env)) : offered;
					const system = [
						agent.instructions,
						caseRun && repository
							? caseRepositoryNote(repository, caseRun.commit)
							: review && repository
								? reviewNote(repository, review)
								: sandbox && repository
									? repositoryNote(repository, branch)
									: filesOnly && repository
										? fileRepositoryNote(repository, branch)
										: null,
						partsNote,
					]
						.filter((part) => typeof part === "string")
						.join("\n\n");
					const maxSteps = sandbox || filesOnly ? MAX_SANDBOX_STEPS : MAX_STEPS;
					let reachedStepLimit = false;
					let invalidToolText = false;
					// The turn was planned unpaused, but a pause can land while its servers connect:
					// read it once more before the first request, which `stopWhen` never sees.
					let stopReason: string | null = null;
					try {
						if (await registry.agentPause(agent.agentId)) stopReason = PAUSE_STOP;
					} catch (error) {
						console.error("Could not check whether the agent was paused", failureForLogs(error));
					}
					if (stopReason) {
						writer.write({ type: "error", errorText: stopReason });
						await end("stopped", stopReason);
						return;
					}
					// The SDK retries a failed provider call inside a step, so the pause and the
					// reservation are read before every attempt. The error is not an `APICallError`,
					// so it is not retried.
					let stopReported = false;
					const readStop = async (budget = true) => {
						if (stopReason) return stopReason;
						try {
							if (await registry.agentPause(agent.agentId)) stopReason = PAUSE_STOP;
						} catch (error) {
							console.error("Could not check whether the agent was paused", failureForLogs(error));
						}
						if (
							budget &&
							!stopReason &&
							this.#costReached(runId, turn.reservation?.costMicros ?? null)
						) {
							stopReason = BUDGET_STOP;
						}
						return stopReason;
					};
					const baseModel = this.modelFor(agent, key, {
						workspace: workspaceId,
						agent: agent.agentId,
						conversation: conversationId,
					});
					const result = streamText({
						// A model given by id alone is resolved by the SDK, not by us: leave it be.
						model:
							typeof baseModel === "string"
								? baseModel
								: wrapLanguageModel({
										model: baseModel,
										middleware: {
											specificationVersion: "v4",
											wrapStream: async ({ doStream }) => {
												const reason = await readStop();
												if (reason) throw new Error(reason);
												const response = await doStream();
												if (agent.provider !== "workers-ai") return response;
												return {
													...response,
													stream: response.stream.pipeThrough(
														guardWorkersAiText(() => {
															invalidToolText = true;
														}),
													),
												};
											},
											wrapGenerate: async ({ doGenerate }) => {
												const reason = await readStop();
												if (reason) throw new Error(reason);
												return doGenerate();
											},
										},
									}),
						...(agent.provider === "anthropic"
							? { providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } }
							: {}),
						system: system === "" ? undefined : system,
						// A turn stopped during a tool call leaves the call without a result, which
						// providers refuse in a later turn.
						messages: await convertToModelMessages(this.messages, {
							tools,
							ignoreIncompleteToolCalls: true,
						}),
						tools,
						stopWhen: async ({ steps }) => {
							// The budget is enforced before a request, not here: a reply that ends the
							// turn exactly at its ceiling succeeds, since no next request is made.
							if (invalidToolText || (await readStop(false))) return true;
							reachedStepLimit = steps.length >= maxSteps;
							return reachedStepLimit;
						},
						abortSignal: options?.abortSignal,
						onStepStart: ({ stepNumber }) => run.stepStarted(stepNumber),
						onStepEnd: (step) => run.stepEnded(step),
						onStepError: ({ stepNumber, error }) => {
							noteFault(error);
							run.stepFailed(stepNumber, stopReason ?? describeFailure(agent, error));
						},
						onEnd: ({ finishReason }) => {
							if (stopReason) return end("stopped", stopReason);
							if (invalidToolText) return end("failed", TEXT_TOOL_ERROR);
							if (finishReason === "error")
								return end("failed", `${agent.name} could not finish its answer.`);
							if (reachedStepLimit)
								return end(
									"step-limit",
									`The run reached its limit of ${maxSteps} model requests.`,
								);
							return end("succeeded");
						},
						onAbort: () => end("stopped"),
						onError: ({ error }) => {
							if (stopReason) return end("stopped", stopReason);
							noteFault(error);
							return end(
								"failed",
								invalidToolText ? TEXT_TOOL_ERROR : describeFailure(agent, error),
							);
						},
					});
					// The finish is written here, not by `toUIMessageStream`, so the turn's changes
					// can be summed into the reply first.
					const ui = toUIMessageStream({
						stream: result.stream,
						tools,
						// The stream's own "start" would open a second message; this one opened it.
						sendStart: false,
						sendFinish: false,
						onError: (error) => {
							if (stopReason) {
								stopReported = true;
								return stopReason;
							}
							noteFault(error);
							console.error("A turn failed", {
								agent: agent.agentId,
								...failureForLogs(error),
							});
							return describeFailure(agent, error);
						},
					});
					await forwardTurn(
						ui,
						(chunk) => writer.write(chunk),
						() => (invalidToolText && !stopReason ? TEXT_TOOL_ERROR : null),
						(message) => end("failed", message),
					);
					if (stopReason && !stopReported) writer.write({ type: "error", errorText: stopReason });
					// The capture itself waits for the first tool call, so a turn that never
					// touched the sandbox has nothing to sum, and asking would start a container.
					// A stopped turn sums nothing either: its git reads would hold up the finish.
					const stopped = options?.abortSignal?.aborted === true;
					if (sandboxTouched && !stopped) await captureChangesBase();
					if (!stopped && changesFrom !== null && sandbox !== null) {
						const changes = await sandbox.turnChanges(changesFrom).catch(() => null);
						if (changes !== null) writer.write({ type: CHANGES_PART, data: changes });
					}
					writer.write({ type: "finish" });
				} catch (error) {
					noteFault(error);
					const message = describeFailure(agent, error);
					await end("failed", message);
					writer.write({ type: "error", errorText: message });
				}
			},
			onError: (error) => {
				console.error("A turn failed", { agent: agent.agentId, ...failureForLogs(error) });
				return describeFailure(agent, error);
			},
		});
		return createUIMessageStreamResponse({ stream });
	}

	#scriptedReleaseTurn(turn: ConversationTurn, abortSignal?: AbortSignal): Response {
		const { registry, conversationId, workspaceId } = this.#parties();
		const { runId, agent } = turn;
		// Interrupted fixture traces stay local too. The Registry receipt still controls dispatch.
		this.ctx.storage.kv.put(`scripted-release-trace:${runId}`, true);
		const run = new RunRecorder(this.#sql, runId, {
			provider: RELEASE_SCRIPT_PROVIDER,
			model: RELEASE_SCRIPT_MODEL,
		});
		const stream = createUIMessageStream({
			execute: async ({ writer }) => {
				writer.write({ type: "start" });
				writer.write({ type: RUN_PART, data: { runId } });
				const unavailable = "The scripted release could not be verified";
				const end = async (
					status: "succeeded" | "failed" | "stopped",
					error: string | null = null,
				) => {
					const finish = run.finish(status, error);
					if (finish) await this.#report(registry, runId, finish);
				};
				try {
					const scope = await registry.scriptedReleaseScopeForRun(
						runId,
						conversationId,
						agent.agentId,
					);
					const model =
						scope?.workspaceId === workspaceId ? this.scriptedReleaseModelFor(scope) : null;
					if (!model) throw new Error(unavailable);
					const result = streamText({
						model,
						prompt: "Run the authenticated staging release fixture.",
						maxRetries: 0,
						abortSignal,
						onStepStart: ({ stepNumber }) => run.stepStarted(stepNumber),
						onStepEnd: (step) => run.stepEnded(step),
						onStepError: ({ stepNumber }) => run.stepFailed(stepNumber, unavailable),
						onEnd: ({ finishReason }) =>
							finishReason === "stop" ? end("succeeded") : end("failed", unavailable),
						onAbort: () => end("stopped"),
						onError: () => end("failed", unavailable),
					});
					const ui = toUIMessageStream({
						stream: result.stream,
						sendStart: false,
						sendFinish: false,
						onError: () => unavailable,
					});
					for await (const chunk of ui) writer.write(chunk);
					writer.write({ type: "finish" });
				} catch {
					await end("failed", unavailable);
					writer.write({ type: "error", errorText: unavailable });
				}
			},
		});
		return createUIMessageStreamResponse({ stream });
	}

	/**
	 * A turn of an agent whose engine runs in the sandbox, on the repository checked out first, with
	 * the workspace's key added to its requests on the way out. Its text and tool calls come to the
	 * chat as it works, and the run's trace records its model requests and tool calls. The turn's
	 * other tools, its MCP servers, `open_pull_request` and a team's edges, are the same as in
	 * Gateweave's loop, and reach the CLI through `engineTools`. Stopping the turn stops the CLI and
	 * the calls under way.
	 */
	#engineTurn(
		engine: SandboxEngine,
		{
			agent,
			key,
			mcpServers,
			toolRules,
			edges,
			repository,
			runId,
			reservation,
			sandbox: sandboxed,
		}: Pick<
			ConversationTurn,
			| "agent"
			| "key"
			| "mcpServers"
			| "toolRules"
			| "edges"
			| "repository"
			| "runId"
			| "reservation"
			| "sandbox"
		>,
		run: RunRecorder,
		partsNote: string | null,
		signal: AbortSignal | undefined,
	): Response {
		const env = this.env as unknown as RuntimeEnv;
		const { workspaceId, conversationId, registry } = this.#parties();
		let fault: ReturnType<typeof serverFaultOf> = null;
		const end = async (status: "succeeded" | "failed" | "stopped", error: string | null = null) => {
			if (error !== null) this.#failure = error;
			const finish = run.finish(status, error);
			if (!finish) return;
			if (status === "failed") console.error("A run failed", { runId, fault: fault ?? "other" });
			await this.#report(
				registry,
				runId,
				status === "failed" && fault !== null ? { ...finish, fault } : finish,
				agent.provider,
			);
		};
		const sandbox = sandboxed ? this.#sandbox() : null;
		const refusal = engineRefusal(agent, key, sandbox !== null, env);
		if (refusal !== null || sandbox === null || key === null) {
			const message = refusal ?? SANDBOX_NOT_OFFERED;
			try {
				gatewayOf(env);
			} catch (error) {
				fault = serverFaultOf(agent.provider, error);
			}
			void end("failed", message);
			return failed(message);
		}
		const branch = conversationBranch(conversationId);
		const stream = createUIMessageStream({
			execute: async ({ writer }) => {
				writer.write({ type: "start" });
				// The reply's run, so the chat can sum up what it used and link to its page.
				writer.write({ type: RUN_PART, data: { runId } });
				let shown: string | null = null;
				const progress = (label: string | null) => {
					if (label === shown) return;
					shown = label;
					writer.write({ type: TURN_PROGRESS_PART, data: { label }, transient: true });
				};
				if (repository) progress("Checking out the repository");
				else if (mcpServers.length > 0) progress("Connecting tools");
				const checkedOut = repository
					? withCheckout(sandbox, repository, branch, {
							onStartingRevision: this.#startingRevisionRecorder(
								registry,
								runId,
								repository,
								mcpServers,
							),
						})
					: null;
				const [problem, toolbox, author] = await Promise.all([
					checkedOut ? checkedOut.ready() : null,
					connectTools(
						mcpServers,
						run,
						signal,
						sandbox,
						this.#oauth(registry),
						undefined,
						this.#toolObserver(registry),
						{
							rules: toolRules,
							agentId: agent.agentId,
							consume: this.#toolLimiter(registry),
						},
					),
					repository
						? this.#commitAuthor(agent.name, repository)()
						: { name: agent.name, email: COMMIT_EMAIL },
				]);
				if (problem) {
					await toolbox.close();
					writer.write({ type: "error", errorText: problem });
					await end("failed", problem);
					return;
				}
				// A turn stopped while it was getting ready: a listener added from here on would never
				// hear a stop that has already been, and the CLI would work on with nobody to stop it.
				if (signal?.aborted) {
					await toolbox.close();
					await end("stopped");
					writer.write({ type: "finish" });
					return;
				}
				progress(null);
				// What the turn changes in the checkout, summed under the reply. The
				// checkout is done by now, before the CLI runs.
				const changesFrom = repository ? await sandbox.changesBase().catch(() => null) : null;
				// The capture awaited above is a window a stop can land in, before the listener
				// below exists: a turn stopped here must not start its CLI.
				if (signal?.aborted) {
					await toolbox.close();
					await end("stopped");
					writer.write({ type: "finish" });
					return;
				}
				const github = repository ? this.#pullRequests(repository) : null;
				const evidence =
					repository && github ? this.#checkEvidenceRetry(registry, repository, github) : null;
				const tools: ToolSet = {
					...toolbox.tools,
					...(checkedOut && repository && evidence
						? pullRequestTools({
								sandbox,
								// The CLI's pull request is made by the same tool, so its work is held to
								// the repository's checks as the work of Gateweave's own loop is.
								checks: this.#checks(registry, repository, sandbox),
								ready: checkedOut.ready,
								github: evidence.github,
								repository,
								branch,
								agentName: agent.name,
								model: disclosureModel(agent.model, engine),
								author: async () => author,
								record: (outcome) => this.#recordPullRequest(registry, runId, outcome),
								recordCheckEvidence: evidence.recordCheckEvidence,
								runId,
								memory: this.#pullRequestMemory(),
								run,
							})
						: {}),
					// An engine's chat knows the call by the engine's own id, not by the id the MCP path hands
					// the tool, so the part names the tool and its text for it to match.
					...edgeTools(run, edges, (edge, text, { toolName, span }, edgeSignal) =>
						this.#takeEdge(run, span, edge, text, edgeSignal, (runId) =>
							writer.write({ type: EDGE_PART, data: { toolName, text, runId } }),
						),
					),
				};
				const offered = Object.keys(tools).length > 0;
				const token = crypto.randomUUID();
				const calls = new AbortController();
				const requests = new Set<number>();
				let stopped = false;
				const stop = () => {
					if (stopped) return;
					calls.abort();
					// A stop can arrive while OpenCode's server is still taking the prompt, before the
					// sandbox has the turn's handle. Only one that reaches the engine closes this retry path.
					void sandbox
						.stopEngine()
						.then((reached) => {
							if (reached) stopped = true;
						})
						.catch(() => {});
				};
				const state = {
					agentId: agent.agentId,
					stopReason: null as string | null,
					costMicros: reservation?.costMicros ?? null,
					token,
					tools: offered ? tools : null,
					signal: calls.signal,
					run,
					requests,
					stop,
				};
				this.#engineTurnState = state;
				const turn = engineTurn(engine, writer, run, agent);
				signal?.addEventListener("abort", stop, { once: true });
				try {
					const note = engineNote(repository, branch, PULL_REQUEST_TOOL in tools);
					progress("Starting the sandbox");
					const events = await sandbox.startEngine({
						engine,
						author,
						prompt: lastUserText(this.messages),
						history: historyOf(this.messages, agent.name),
						system: [agent.instructions, note, partsNote]
							.filter((part) => typeof part === "string")
							.join("\n\n"),
						provider: agent.provider,
						model: agent.model,
						cwd: repository ? SANDBOX_REPOSITORY_PATH : SANDBOX_ROOT,
						access: {
							key,
							metadata: {
								workspace: workspaceId,
								agent: agent.agentId,
								conversation: conversationId,
							},
							tools: offered ? { conversation: this.name, token } : null,
							meter: { conversation: this.name, token },
						},
					});
					// A pause or abort could have been asked for in the startup window above, when the
					// sandbox did not have the engine's handle yet. Now that it does, reach it.
					if ((state.stopReason || signal?.aborted) && !stopped) stop();
					// startEngine resolving means the process is up, not that it has spoken; the
					// label stays until the engine's first line (the finally clears a silent turn's).
					let started = false;
					for await (const line of linesOf(events)) {
						if (!started) {
							started = true;
							progress(null);
						}
						turn.take(line);
					}
				} catch (error) {
					console.error(`${ENGINE_NAMES[engine]}'s turn failed`, failureForLogs(error));
				} finally {
					progress(null);
					signal?.removeEventListener("abort", stop);
					await this.#meteredRequests(requests);
					if (this.#engineTurnState?.token === token) this.#engineTurnState = null;
					calls.abort();
					await toolbox.close();
				}
				const ended = turn.end();
				if (state.stopReason) {
					writer.write({ type: "error", errorText: state.stopReason });
					await end("stopped", state.stopReason);
				} else if (signal?.aborted) {
					await end("stopped");
				} else {
					const outcome = await settle(ended, ENGINE_NAMES[engine], sandbox);
					if (outcome.status === "failed") {
						writer.write({ type: "error", errorText: outcome.error });
						await end("failed", outcome.error);
					} else {
						await end("succeeded");
					}
				}
				if (changesFrom !== null && !signal?.aborted) {
					const changes = await sandbox.turnChanges(changesFrom).catch(() => null);
					if (changes !== null) writer.write({ type: CHANGES_PART, data: changes });
				}
				writer.write({ type: "finish" });
			},
			onError: (error) => {
				console.error(`${ENGINE_NAMES[engine]}'s turn failed`, failureForLogs(error));
				const message = `${ENGINE_NAMES[engine]} could not finish.`;
				void end("failed", message);
				return message;
			},
		});
		return createUIMessageStreamResponse({ stream });
	}

	/**
	 * Takes one of a team's edges: a nested turn of the agent at the other end, in a new
	 * conversation. The caller's trace gets a span for it, which the nested run points back to.
	 */
	async #takeEdge(
		run: RunRecorder,
		span: string,
		edge: TurnEdge,
		text: string,
		signal?: AbortSignal,
		note?: (nestedRunId: string) => void,
	): Promise<string> {
		const env = this.env as unknown as RuntimeEnv;
		const { workspaceId } = this.#parties();
		let nested: NestedConversation | undefined;
		let outcome: NestedTurnOutcome;
		// The nested turn stops with the turn that waits for it.
		const stop = () => {
			nested?.stopNestedTurn().catch(() => {});
		};
		signal?.addEventListener("abort", stop, { once: true });
		try {
			const name = conversationName(workspaceId, crypto.randomUUID());
			const here = objectsIn(env.CONVERSATIONS, this.ctx.id.jurisdiction);
			nested = (await getAgentByName(here, name)) as unknown as NestedConversation;
			const { kind, team, to } = edge;
			outcome = await nested.nestedTurn({
				text,
				parentTargets: {
					tainted: run.targets.tainted,
					...(run.targets.source?.() ?? { trusted: [...run.targets.trusted] }),
				},
				via: { parentRunId: run.runId, parentSpanId: span, kind, team, to },
			});
		} catch (error) {
			run.edgeEnded(span, { childRunId: null, error: "It could not be reached" });
			console.error("An edge could not be taken", { edge: edge.kind, ...failureForLogs(error) });
			throw new Error(`${edge.name} could not be reached`);
		} finally {
			signal?.removeEventListener("abort", stop);
		}
		const error = "error" in outcome ? outcome.error : null;
		run.edgeEnded(span, { childRunId: outcome.runId, error });
		// The reply's call names the run it started, so the chat can open that run's page.
		if (outcome.runId !== null) note?.(outcome.runId);
		if ("error" in outcome) {
			// A turn the registry refused leaves a conversation it never heard of.
			if (outcome.runId === null) await nested.destroy().catch(() => {});
			throw new Error(outcome.error);
		}
		return outcome.answer ?? `${edge.name} has the message and takes a turn of its own on it.`;
	}

	/**
	 * The repository's files kept in this conversation's own storage, with GitHub tokens made in
	 * the Worker for the one repository and only when a read or a push asks. Null where the app is
	 * not set up, which the registry refuses first.
	 */
	#fileStore(): FileStore | null {
		const env = this.env as unknown as RuntimeEnv;
		const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = env;
		if (!appId || !privateKey) return null;
		const app = sharedApp({ appId, privateKey });
		return new FileStore(this.ctx.storage, (repository, access) =>
			app.repositoryToken(repository.installationId, repository.externalId, { contents: access }),
		);
	}

	/**
	 * Where the pull requests of a sandbox's work are made: GitHub, through the deployment's GitHub
	 * App. None on a server that is not one, whose registry refuses turns with a repository anyway.
	 */
	#pullRequests(repository: SandboxRepository): PullRequestPort | null {
		const env = this.env as unknown as RuntimeEnv;
		const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = env;
		if (!appId || !privateKey) return null;
		return gitHubPullRequests(sharedApp({ appId, privateKey }), repository);
	}

	/** The posting side of a review, made by the app's installation and invisible to the sandbox. */
	#reviewPost(repository: SandboxRepository) {
		const env = this.env as unknown as RuntimeEnv;
		const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = env;
		if (!appId || !privateKey) return null;
		return gitHubReviewPost(sharedApp({ appId, privateKey }), repository);
	}

	/**
	 * The repository's checks for `open_pull_request`: the commands as the registry holds
	 * them when the tool is called, asked by the id GitHub gave the repository the turn began with,
	 * and the sandbox they run in. The registry is the only place they are read from.
	 */
	#checks(
		registry: DurableObjectStub<RegistryDO>,
		repository: SandboxRepository,
		sandbox: CheckPort,
	): ChecksOptions {
		return { commands: () => registry.repositoryChecks(repository.externalId), sandbox };
	}

	/**
	 * Who a sandbox's commits are by: the GitHub App's bot, which GitHub links to its commits, so a
	 * repository's CLA check can read them. The agent's name stays on them. Falls back to the
	 * agent's address when the app is not set up or the lookup fails, which must not fail the push.
	 */
	#commitAuthor(name: string, repository: SandboxRepository): () => Promise<CommitAuthor> {
		const env = this.env as unknown as RuntimeEnv;
		const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = env;
		const fallback = { name, email: COMMIT_EMAIL };
		if (!appId || !privateKey) return async () => fallback;
		const app = sharedApp({ appId, privateKey });
		return async () => {
			try {
				const bot = await app.botIdentity(repository.installationId);
				return { name, email: bot.email };
			} catch (error) {
				console.error("A commit's author was not looked up", failureForLogs(error));
				return fallback;
			}
		};
	}

	/**
	 * The registry write and exact-head draft conversion of one proposal's trusted evidence, kept
	 * in the conversation's outbox before either is tried. The port's conversion completes the
	 * pending unit; a failure leaves it for `enforceCheckEvidence` after the turn or a restart.
	 */
	#checkEvidenceRetry(
		registry: DurableObjectStub<RegistryDO>,
		repository: SandboxRepository,
		github: PullRequestPort,
	): {
		github: PullRequestPort;
		recordCheckEvidence: (number: number, head: string, missingWhy: boolean) => Promise<void>;
	} {
		const recordCheckEvidence = async (number: number, head: string, missingWhy: boolean) => {
			const work = queueCheckEvidence(this.#sql, { repository, number, head, missingWhy });
			// Even a crash before the first write finishes wakes for this row; an immediate
			// failure may retry sooner and later passes refine the time from the outbox.
			await this.schedule(FIRST_CHECK_EVIDENCE_RETRY_SECONDS, "enforceCheckEvidence", undefined, {
				idempotent: true,
			});
			try {
				await this.#deliverCheckEvidence(registry, work);
				completeCheckEvidence(this.#sql, work);
			} catch (error) {
				this.ctx.waitUntil(this.enforceCheckEvidence());
				throw error;
			}
		};
		return { github, recordCheckEvidence };
	}

	/** Writes one evidence id after any earlier write for the same exact head finishes. */
	async #deliverCheckEvidence(
		registry: DurableObjectStub<RegistryDO>,
		work: QueuedCheckEvidenceWork,
	): Promise<void> {
		await this.#evidenceDelivery.send(work, async () => {
			if (!isCheckEvidenceCurrent(this.#sql, work)) return;
			await registry.recordPullRequestEvidence(
				work.repository.externalId,
				work.number,
				work.head,
				work.missingWhy,
			);
			if (!isCheckEvidenceCurrent(this.#sql, work)) return;
			if (work.missingWhy && isCheckEvidenceCurrent(this.#sql, work)) {
				const github = this.#pullRequests(work.repository);
				if (!github) throw new Error("GitHub is not set up on this server");
				await github.convertIfReady?.(work.number, work.head);
			}
		});
	}

	/**
	 * Writes the check evidence waiting in this conversation's outbox. The registry write and the
	 * exact-head conversion are both idempotent, so a retry can safely finish either side of a
	 * crash. Wakes again while bounded backoff has another try due.
	 */
	async enforceCheckEvidence(): Promise<void> {
		this.#enforcingEvidence ??= (async () => {
			try {
				const { registry } = this.#parties();
				const next = await sendDueCheckEvidence(this.#sql, (work) =>
					this.#deliverCheckEvidence(registry, work),
				);
				if (next !== null) await this.schedule(new Date(next), "enforceCheckEvidence");
			} catch (error) {
				console.error("Check evidence was not enforced", failureForLogs(error));
			} finally {
				this.#enforcingEvidence = null;
			}
		})();
		return this.#enforcingEvidence;
	}

	/**
	 * What this conversation's `open_pull_request` calls proposed, kept in the conversation's own
	 * store so it outlives the turn: a call retried after an eviction returns the first outcome
	 * instead of running the checks and opening the pull request again. Only this tool
	 * writes under the prefix, so what comes back is what it wrote.
	 */
	#pullRequestMemory(): PullRequestMemory {
		const kv = this.ctx.storage.kv;
		return {
			recall: async (key) => kv.get<PullRequestMemoryEntry>(key) ?? null,
			remember: async (key, entry) => {
				kv.put(key, entry);
			},
		};
	}

	/** Keeps whether a review was posted in the conversation's own store across an eviction. */
	#reviewPostMemory(): ReviewPostMemory {
		const kv = this.ctx.storage.kv;
		return {
			recall: async (key) => kv.get<boolean>(key) === true,
			remember: async (key) => {
				kv.put(key, true);
			},
		};
	}

	/**
	 * Keeps the counts of what a review found in the registry and posts the review on GitHub.
	 * The findings stay in this conversation, as the result of `submit_review`. A failure is
	 * thrown: the tool then lets the review submit again.
	 */
	async #recordReview(
		registry: DurableObjectStub<RegistryDO>,
		runId: string,
		{ findings }: ReviewOutcome,
		context?: {
			repository: SandboxRepository;
			review: { number: number; head: string; runsPage?: string | null };
			agentName: string;
		},
	): Promise<void> {
		await registry.recordReviewCounts(runId, reviewCountsOf({ findings }));
		if (!context) return;
		const post = this.#reviewPost(context.repository);
		const env = this.env as { GITHUB_APP_ID?: string; GITHUB_APP_PRIVATE_KEY?: string };
		const reconcile =
			env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY
				? gitHubReviewReconcile(
						sharedApp({ appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY }),
						context.repository,
					)
				: null;
		if (!post || !reconcile)
			throw new Error("GitHub is not set up on this server, so the review cannot be posted");
		const rendered = renderReview({
			findings,
			agentName: context.agentName,
			runsPage: context.review.runsPage ?? null,
		});
		await postReviewOnce(
			post,
			{
				key: `review-post:${runId}`,
				number: context.review.number,
				commitId: context.review.head,
				summary: rendered.summary,
				comments: rendered.comments,
			},
			this.#reviewPostMemory(),
			reconcile,
		);
	}

	/** Puts the pull request on the run. One that fails waits and is tried again. */
	async #recordPullRequest(
		registry: DurableObjectStub<RegistryDO>,
		runId: string,
		{
			repository,
			repositoryExternalId,
			number,
			url,
			head,
			branch,
			state,
			draft,
			draftReason,
			oracle,
		}: RecordedPullRequest,
	): Promise<void> {
		try {
			queueRunReport(this.#sql, runId, {
				kind: "pull-request",
				payload: {
					repository,
					number,
					url,
					...(repositoryExternalId === undefined ? {} : { repositoryExternalId }),
					// What a review of the run's work needs; the registry keeps the last call's.
					head,
					...(branch === undefined ? {} : { branch }),
					...(state === undefined ? {} : { state }),
					...(draft === undefined ? {} : { draft }),
					// Made by the tool of the checks' status and the changed files: never a command's output.
					...(draft && draftReason ? { draftReason } : {}),
					...(oracle === undefined ? {} : { oracle }),
				},
			});
			await this.#deliverRunReports(registry, runId);
		} catch (error) {
			console.error("A run's pull request was not recorded", { runId, ...failureForLogs(error) });
		}
	}

	/** Sends what waits for the registry about runs, and wakes again while something does. */
	async #deliverRunReports(registry: DurableObjectStub<RegistryDO>, runId?: string): Promise<void> {
		const next = await sendRunReports(
			this.#sql,
			(run, report) =>
				report.kind === "finish"
					? Promise.resolve(registry.finishRun(run, report.payload))
					: Promise.resolve(registry.recordRunPullRequest(run, report.payload)),
			runId,
		);
		if (next !== null) await this.schedule(new Date(next), "retryRunReports");
	}

	/** The alarm entrypoint for reports whose first write failed, or whose object was evicted. */
	async retryRunReports(): Promise<void> {
		try {
			await this.#deliverRunReports(this.#parties().registry);
		} catch (error) {
			console.error("Run reports were not retried", failureForLogs(error));
		}
	}

	/** Deletes the conversation, and its sandbox with it, keeping nothing of either. */
	override async destroy(): Promise<void> {
		const sandbox = this.#sandbox();
		if (sandbox) {
			// The sandbox's keys go first, and a failure fails the destroy: the registry's queue
			// asks again while it does, so the conversation is noted done only once they are gone.
			await sandbox.markForForget();
			await sandbox.forgetKeys();
		}
		await super.destroy();
	}

	/**
	 * The conversation's sandbox, under its own name; none where the deployment offers none, in
	 * which case the registry refuses the turns that need one.
	 */
	#sandbox(): Sandbox | null {
		const env = this.env as unknown as RuntimeEnv;
		const sandboxes = env.SANDBOX && objectsIn(env.SANDBOX, this.ctx.id.jurisdiction);
		return (
			(sandboxes?.getByName(this.ctx.id.name ?? this.name) as unknown as Sandbox | undefined) ??
			null
		);
	}

	/** The conversation's SQLite, with the trace's tables made on first use. */
	get #sql(): Sql {
		const sql = this.sql.bind(this) as Sql;
		if (!this.#traceTables) {
			createTraceTables(sql);
			createOutbox(sql);
			createCheckEvidenceOutbox(sql);
			createRunReportOutbox(sql);
			createRunMessages(sql);
			this.#traceTables = true;
		}
		return sql;
	}

	/**
	 * The OAuth clients of the turn's servers connected through OAuth: their tokens live
	 * in the registry, sealed, and are refreshed there.
	 */
	#oauth(registry: DurableObjectStub<RegistryDO>): OAuthProviders {
		return (assetId) => new RegistryOAuthProvider(registry, assetId, {});
	}

	/** Reports the tool definitions a connection offered, and receives the accepted pin after it. */
	#toolObserver(registry: DurableObjectStub<RegistryDO>): McpToolObserver {
		return async (observation) => await registry.observeMcpTools(observation);
	}

	#toolLimiter(registry: DurableObjectStub<RegistryDO>): ToolLimitCounter {
		return async (request) => await registry.consumeToolLimits(request);
	}

	/** The workspace and conversation this is, from its name, and the workspace's registry. */
	#parties() {
		const env = this.env as unknown as RuntimeEnv;
		const [workspaceId = "", conversationId = ""] = this.name.split(SEPARATOR);
		// The workspace's objects are all where this one is (`move.ts` in the registry package).
		const registry = objectsIn(env.REGISTRY, this.ctx.id.jurisdiction).getByName(workspaceId);
		return { workspaceId, conversationId, registry };
	}

	#startingRevisionRecorder(
		registry: DurableObjectStub<RegistryDO>,
		runId: string,
		repository: SandboxRepository,
		mcpServers: TurnMcpServer[],
		runtimePolicy?: EvaluationRuntimePolicy,
	): ((commit: string) => Promise<void>) | undefined {
		// A local MCP process can touch this sandbox before the checkout completes.
		if (mcpServers.some((server) => "transport" in server && server.transport === "stdio")) return;
		return async (commit) => {
			try {
				await registry.recordRunStartingRevision(
					runId,
					{ repositoryId: repository.externalId, commit },
					runtimePolicy,
				);
			} catch (error) {
				console.error("A run's starting revision was not recorded", {
					runId,
					...failureForLogs(error),
				});
			}
		};
	}

	/** Tells the registry how a run ended. One that fails waits; the turn goes on. */
	async #report(
		registry: DurableObjectStub<RegistryDO>,
		runId: string,
		finish: Parameters<RegistryDO["finishRun"]>[1],
		provider?: string,
	): Promise<void> {
		try {
			queueRunReport(this.#sql, runId, { kind: "finish", payload: finish });
			await this.#deliverRunReports(registry, runId);
		} catch (error) {
			console.error("A run's end was not recorded", { runId, ...failureForLogs(error) });
		}
		await this.#deliverToolCallReports(registry, runId);
		if (!this.ctx.storage.kv.get<boolean>(`scripted-release-trace:${runId}`)) {
			exportAiFigures(
				this.env as unknown as RuntimeEnv,
				this.ctx,
				() => {
					const [run] = this.#sql<{
						started_at: number;
					}>`SELECT started_at FROM trace_runs WHERE id = ${runId}`;
					if (!run) throw new Error("Missing run timing");
					return {
						startedAt: run.started_at,
						endedAt: finish.endedAt,
						failed: finish.status !== "succeeded",
						spans: readTrace(this.#sql, runId),
					};
				},
				provider,
			);
			queueExport(this.#sql, runId);
			this.ctx.waitUntil(this.exportTraces());
		}
	}

	/**
	 * Uploads one bounded page of the run's durable tool-call chunks, deleting each only after the
	 * registry takes it. A failure or remaining backlog is retried by alarm and on restart, so one
	 * bad RPC cannot silently thin the ledger and a large one cannot exhaust this object's memory.
	 */
	async #deliverToolCallReports(
		registry: DurableObjectStub<RegistryDO>,
		runId?: string,
		retryPayload: ToolCallReportRetryPayload = { after: "run-finish" },
	): Promise<void> {
		let failed = false;
		for (const chunk of pendingToolCallReports(this.#sql, runId)) {
			try {
				if (!(await registry.recordToolCalls(chunk.runId, chunk.calls))) {
					throw new Error("The run is not in the registry");
				}
				completeToolCallReport(this.#sql, chunk.runId, chunk.chunkIndex);
			} catch (error) {
				failed = true;
				console.error("A run's tool calls were not all recorded", {
					runId: chunk.runId,
					...failureForLogs(error),
				});
				break;
			}
		}
		if (failed || hasPendingToolCallReports(this.#sql)) {
			await this.schedule(TOOL_CALL_REPORT_RETRY_SECONDS, "retryToolCallReports", retryPayload, {
				idempotent: true,
			});
		}
	}

	/** The alarm entrypoint for chunks whose first upload failed, or whose object was evicted. */
	async retryToolCallReports(_payload?: unknown, schedule?: { id: string }): Promise<void> {
		try {
			if (!hasPendingToolCallReports(this.#sql)) return;
			// A one-shot can idempotently match the alarm currently executing it. Naming the next
			// retry after that alarm gives it a different identity while duplicate callers still share
			// one pending retry.
			await this.#deliverToolCallReports(this.#parties().registry, undefined, {
				after: schedule?.id ?? "restart",
			});
		} catch (error) {
			console.error("Tool call reports were not retried", failureForLogs(error));
		}
	}

	/**
	 * Sends the traces of the runs that ended to the workspace's OpenTelemetry endpoint, if it has
	 * one, and wakes again when a failed one is due to be tried again (`./telemetry-export.ts`).
	 * Never throws: the export is a copy.
	 */
	async exportTraces(): Promise<void> {
		this.#exporting ??= (async () => {
			try {
				const { workspaceId, registry } = this.#parties();
				const next = await sendDue(this.#sql, registry, workspaceId);
				if (next !== null) await this.schedule(new Date(next), "exportTraces");
			} catch (error) {
				console.error("Run traces were not exported", failureForLogs(error));
			} finally {
				this.#exporting = null;
			}
		})();
		return this.#exporting;
	}

	/** Only the server changes the state, and this agent keeps none. */
	override validateStateChange(_state: unknown, source: unknown): void {
		if (source !== "server") throw new Error("This conversation's state is not changed here");
	}
}

/** Follows a turn of the engine. */
function engineTurn(
	engine: SandboxEngine,
	sink: ChunkSink,
	run: RunRecorder,
	agent: AgentSnapshot,
): EngineTurn {
	switch (engine) {
		case "claude-code":
			return new ClaudeCodeTurn(sink, run, agent);
		case "codex":
			return new CodexTurn(sink, run, agent);
		case "opencode":
			return new OpenCodeTurn(sink, run, agent);
	}
}

/**
 * Why a turn of an engine cannot start, in words for whoever is chatting; null when it can. The
 * registry enforces the agent's side, so these are the server's: a sandbox, the workspace's key and
 * a working AI Gateway setting.
 */
function engineRefusal(
	agent: AgentSnapshot,
	key: string | null,
	sandboxed: boolean,
	settings: GatewaySettings,
): string | null {
	if (!sandboxed) return SANDBOX_NOT_OFFERED;
	if (key === null) return `${providerMissing(agent.provider)}, so no agent can answer`;
	try {
		gatewayOf(settings);
	} catch (error) {
		if (error instanceof SettingsError) return error.message;
		throw error;
	}
	return null;
}

/** The text of the latest message from the person chatting. */
function lastUserText(messages: UIMessage[]): string {
	const message = messages.findLast((candidate) => candidate.role === "user");
	return (message?.parts ?? [])
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n");
}

/**
 * Where a trigger's run can be followed, said to the agent after the trigger's message. The app
 * passes `runs`; anything that is not an http(s) address of a sensible length is left out, so the
 * message never carries what it should not.
 */
function runPage(runs: string | null, runId: string): string | null {
	return runs !== null && runs.length <= 2000 && /^https?:\/\/[^\s]+\/$/.test(runs)
		? `${runs}${runId}`
		: null;
}

function runPageNote(runs: string, runId: string): string {
	const page = runPage(runs, runId);
	return page === null
		? `This run is ${runId} in Gateweave Agents.`
		: `This run's page, where people can follow your work in Gateweave Agents: ${page}`;
}

/** The text of the conversation's last answer, cut to what a caller's model reads. */
function answerOf(messages: UIMessage[], name: string): string {
	const message = messages.findLast((candidate) => candidate.role === "assistant");
	const text = (message?.parts ?? [])
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n")
		.trim();
	if (text === "") return `${name} finished without an answer.`;
	return text.length <= MAX_ANSWER
		? text
		: `${text.slice(0, MAX_ANSWER)}\n\n[${name}'s answer was cut short here.]`;
}

/** A turn that ends before the model is called, with why. */
function failed(message: string): Response {
	return createUIMessageStreamResponse({
		stream: createUIMessageStream({
			execute: ({ writer }) => writer.write({ type: "error", errorText: message }),
		}),
	});
}

/** The sources of messages no person wrote: a trigger's or a check's, and a team's edge. */
const NOT_A_PERSON = new Set(["trigger", "edge"]);

/** Whether the turn a restart cut short may be taken up again: only a person's. */
export function goesOnAfterRestart(messages: readonly UIMessage[]): boolean {
	const last = [...messages].reverse().find((message) => message.role === "user");
	const source = (last?.metadata as { source?: unknown } | undefined)?.source;
	return !(typeof source === "string" && NOT_A_PERSON.has(source));
}
