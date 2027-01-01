import { useAgentChat } from "@cloudflare/ai-chat/react";
import type { ChangesPartData } from "@gateweave/agents-model";
import { PULL_REQUEST_TOOL, SESSION_ENDED, type TeamEdgeKind } from "@gateweave/agents-model";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useAgent } from "agents/react";
import { getToolName, type UIMessage } from "ai";
import {
	ArrowUp,
	CircleAlert,
	Forward,
	GitPullRequestArrow,
	LoaderCircle,
	MessageCircleQuestionMark,
	Send,
	Square,
	Wrench,
} from "lucide-react";
import {
	type ComponentType,
	type FormEvent,
	type KeyboardEvent,
	type MouseEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { EDGE_STYLES } from "#/components/registry/team-graph";
import { replyEnding } from "#/components/runs/run-labels";
import { Button } from "#/components/ui/button";
import { Textarea } from "#/components/ui/textarea";
import { useWorkspace } from "#/components/workspace/context";
import { changesOf } from "#/lib/changes-part";
import { edgeRunsOf } from "#/lib/edge-part";
import { keepText, keptKey, readKept } from "#/lib/kept-text";
import { type PendingTurn, pendingTurnAfter, stopFrame } from "#/lib/pending-turn";
import { runIdOf } from "#/lib/run-part";
import { type RunSummary, runSummary } from "#/lib/runs";
import {
	type CallState,
	describeEdgeCall,
	describePullRequestCall,
	describeToolCall,
	describeToolTarget,
	reasoningOf,
	type ToolCallPart,
	toolCallsOf,
} from "#/lib/tool-calls";
import { isMarkedTriggerMessage, readTriggerMessage } from "#/lib/trigger-message";
import { turnProgressOf } from "#/lib/turn-progress";
import { formatCost, formatTokens } from "#/lib/usage";
import { cn } from "#/lib/utils";
import { ActionContext } from "./action-context";
import { ChooseContext } from "./choose-context";
import { CopyButton, Markdown } from "./markdown";
import { TriggerCard, TriggerText } from "./trigger-card";

const chatRoute = getRouteApi("/$workspace/chat");

interface ConversationProps {
	slug: string;
	conversationId: string;
	agentName: string;
	members: readonly string[] | null;
	disabled: boolean;
	onTurnEnd: () => void;
	onBusyChange?: (busy: boolean) => void;
}

/** A new socket closed sooner than this after the last one would close the next one too. */
const REOPEN_AT_MOST_EVERY_MS = 5_000;

/** A press this soon after another is the same one, doubled. */
const SECOND_PRESS_MS = 500;

/** Why this conversation cannot go on in this page. */
type Ended = "signed-out" | "no-access";

/**
 * Asks the gateway whether a socket for this conversation would open now, which a failed handshake
 * does not say. Null means it could not tell, which usually means the network.
 */
async function endedForNow(path: string): Promise<Ended | "open" | null> {
	const response = await fetch(path, { method: "HEAD", cache: "no-store" }).catch(() => null);
	if (response?.ok) return "open";
	if (response?.status === 401) return "signed-out";
	if (response?.status === 404) return "no-access";
	return null;
}

/**
 * A live conversation. A socket keeps the session it opened with and closes for good at the first
 * message after that session ends or its person leaves the workspace, with that message refused.
 * This browser may hold a newer session by then, as it does after changing a password, so going on
 * takes a new socket, which a new key gives. What was being written outlasts the socket here.
 */
export function ConversationView(props: ConversationProps) {
	const [socket, setSocket] = useState(0);
	// True for the one render between two sockets. The chat hook keeps what it read for a conversation
	// until the component that read it has gone, so a new one mounted in its place would get the
	// messages from when the page opened.
	const [betweenSockets, setBetweenSockets] = useState(false);
	// What is being written survives loading the page again, as after a release.
	const { userId } = useWorkspace();
	const keptAt = keptKey(userId, `chat:${props.conversationId}`);
	const [draft, setDraft] = useState(() => readKept(keptAt));
	useEffect(() => keepText(keptAt, draft), [keptAt, draft]);
	const [notSent, setNotSent] = useState(false);
	const [ended, setEnded] = useState<Ended | null>(null);
	const reopenedAt = useRef(0);
	const path = `/api/chat/${encodeURIComponent(props.slug)}/${props.conversationId}`;

	useEffect(() => {
		if (!betweenSockets) return;
		setBetweenSockets(false);
		setSocket((current) => current + 1);
	}, [betweenSockets]);

	function giveBack(unsent: string) {
		if (unsent) setDraft((typed) => (typed ? `${unsent}\n\n${typed}` : unsent));
	}

	// The server closed the socket for good. Without a network to ask, a new socket waits for one.
	async function onSessionClosed(unsent: string) {
		giveBack(unsent);
		const now = await endedForNow(path);
		if (now === "signed-out" || now === "no-access") {
			setEnded(now);
		} else if (Date.now() - reopenedAt.current < REOPEN_AT_MOST_EVERY_MS) {
			setEnded("signed-out");
		} else {
			reopenedAt.current = Date.now();
			setNotSent(Boolean(unsent));
			setBetweenSockets(true);
		}
	}

	// The socket dropped and is trying again, which goes on for ever if the gateway refuses it.
	function onSocketRefused(reason: Ended, unsent: string) {
		giveBack(unsent);
		setEnded(reason);
	}

	if (betweenSockets) return null;

	return (
		<LiveConversation
			key={socket}
			{...props}
			draft={draft}
			onDraftChange={setDraft}
			notSent={notSent}
			onSend={() => setNotSent(false)}
			ended={ended}
			onSessionClosed={onSessionClosed}
			onSocketRefused={onSocketRefused}
			probePath={path}
		/>
	);
}

/**
 * One socket's conversation: its messages, the reply as it streams in, and the box to write the
 * next message. It connects through the app's chat gateway, which checks that the conversation is
 * the caller's, and reads the messages so far before it shows (so it suspends until then). In a
 * conversation with a team, `members` are the names of the team's members, to show each call over
 * an edge by the member it went to.
 */
function LiveConversation({
	slug,
	conversationId,
	agentName,
	members,
	disabled,
	onTurnEnd,
	onBusyChange,
	draft,
	onDraftChange,
	notSent,
	onSend,
	ended,
	onSessionClosed,
	onSocketRefused,
	probePath,
}: ConversationProps & {
	draft: string;
	onDraftChange: (draft: string) => void;
	notSent: boolean;
	onSend: () => void;
	ended: Ended | null;
	onSessionClosed: (unsent: string) => Promise<void>;
	onSocketRefused: (reason: Ended, unsent: string) => void;
	probePath: string;
}) {
	const { demo } = useWorkspace();
	// The words last sent, until a reply starts: a socket closing over them means they were refused.
	const sending = useRef("");
	// Read by callbacks that run before the state below reaches a render.
	const closing = useRef(false);
	const [closed, setClosed] = useState<{ refused: boolean } | null>(null);
	const box = useRef<HTMLTextAreaElement>(null);
	const asking = useRef(false);
	const agent = useAgent({
		agent: "ConversationAgent",
		basePath: `api/chat/${encodeURIComponent(slug)}/${conversationId}`,
		onConnectionError: (failure) => {
			if (failure.code !== SESSION_ENDED) return;
			closing.current = true;
			setClosed({ refused: Boolean(sending.current) });
			void onSessionClosed(sending.current);
		},
		onClose: () => void askWhyItDropped(),
	});

	// One question per close, with the library's own wait between tries, while someone's away too: a
	// laptop that slept through its session's end should say so before they write to it.
	async function askWhyItDropped() {
		if (closing.current || asking.current) return;
		asking.current = true;
		const now = await endedForNow(probePath);
		asking.current = false;
		if (closing.current || (now !== "signed-out" && now !== "no-access")) return;
		closing.current = true;
		agent.close();
		setClosed({ refused: Boolean(sending.current) });
		onSocketRefused(now, sending.current);
	}

	// What the turn says it is doing, from its transient progress parts; null once it has answered.
	const [progress, setProgress] = useState<string | null>(null);
	// Both run for a turn the socket cut off too. That turn is not over but refused, or still waiting
	// to be, and refreshing the page for it would take someone whose session ended to the sign-in page
	// without what they wrote.
	const turnEnded = () => {
		if (closing.current || agent.readyState !== WebSocket.OPEN) return;
		sending.current = "";
		setProgress(null);
		onTurnEnd();
	};
	const { messages, sendMessage, stop, status, error, clearError, isStreaming, isRecovering } =
		useAgentChat({
			agent,
			onFinish: turnEnded,
			onError: turnEnded,
			// A turn's progress parts are transient: they pass through here and never join its messages.
			onData: (chunk) => {
				const label = turnProgressOf(chunk);
				if (label !== undefined) setProgress(label);
			},
		});
	// A turn this page found waiting to begin, which the hook says nothing of until its reply starts.
	const [pending, setPending] = useState<PendingTurn>(null);
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			const frame: unknown = event.data;
			if (typeof frame === "string") setPending((current) => pendingTurnAfter(current, frame));
		};
		// The next socket asks again.
		const onClose = () => setPending(null);
		agent.addEventListener("message", onMessage);
		agent.addEventListener("close", onClose);
		return () => {
			agent.removeEventListener("message", onMessage);
			agent.removeEventListener("close", onClose);
		};
	}, [agent]);
	// A turn this page sent, from the moment it is sent until it ends, fails or is stopped. The hook's
	// own status cannot be relied on for that: a message sent before a new socket has heard whether a
	// turn was left running is set back to ready by that answer, with the turn still under way.
	const [sent, setSent] = useState(false);
	const answering = sent || status === "submitted" || isStreaming || isRecovering;
	const busy = !closed && (answering || pending !== null);
	// Nothing of the reply has come yet: no text, reasoning or tool call, though the stream may
	// already be open (its "start" arrives before the first content) or a progress part may be
	// saying what the turn is doing.
	const last = messages.at(-1);
	// An empty text part exists from text-start, before the first delta; only content counts.
	const replyBegan =
		last?.role === "assistant" &&
		last.parts.some((part) => {
			if (part.type === "text" || part.type === "reasoning") return part.text.length > 0;
			return part.type.startsWith("tool-") || part.type === "dynamic-tool" || part.type === "file";
		});
	const waiting =
		status === "submitted" ||
		(pending !== null && !answering) ||
		(sent && !isStreaming && messages.at(-1)?.role === "user") ||
		(isStreaming && !replyBegan);
	// What the newest turn of this page came to, for who hears the page rather than sees it.
	const [turn, setTurn] = useState<"taken" | "begun" | "stopped" | null>(null);
	const replying = busy && !waiting && replyBegan;
	useEffect(() => {
		if (busy) setTurn(replying ? "begun" : "taken");
	}, [busy, replying]);
	const heard = busy
		? `${agentName} is replying`
		: error || closed || turn === null || (turn === "taken" && !replyBegan)
			? // A turn that ended before its reply began, as when another page stopped it, says nothing.
				""
			: turn === "stopped"
				? "Stopped"
				: `${agentName} replied`;
	const end = useRef<HTMLDivElement>(null);
	// The refused words went into the list as soon as they were sent, and are back in the box now.
	const shown =
		closed?.refused && messages.at(-1)?.role === "user" ? messages.slice(0, -1) : messages;

	useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);

	useEffect(() => {
		if (status === "streaming") sending.current = "";
	}, [status]);

	// The box is a new one now, and the words that came back are one key press from going.
	useEffect(() => {
		if (notSent) box.current?.focus();
	}, [notSent]);

	// Follow the reply as it grows.
	// biome-ignore lint/correctness/useExhaustiveDependencies: scrolls whenever the messages change.
	useEffect(() => {
		end.current?.scrollIntoView({ block: "end" });
	}, [messages]);

	// A choice an agent offers goes into the box, after what is there, and waits to be sent. It must
	// stay the same function while someone types, or each key would draw every reply again.
	// The agents the chat's own page already loaded: drawing a button asks the server for nothing.
	const agents = chatRoute.useLoaderData()?.agents;
	const actions = useMemo(() => (agents ? { slug, agents } : null), [slug, agents]);
	const typed = useRef(draft);
	typed.current = draft;
	const choose = useCallback(
		(text: string) => {
			const before = typed.current.trimEnd();
			onDraftChange(before ? `${before}\n\n${text}` : text);
			box.current?.focus();
		},
		[onDraftChange],
	);

	async function send(event?: FormEvent) {
		event?.preventDefault();
		const text = draft.trim();
		if (!text || busy || disabled || closed) return;
		clearError();
		onDraftChange("");
		onSend();
		sending.current = text;
		setSent(true);
		try {
			// Settles when the turn is over, however it ended.
			await sendMessage({ text });
		} finally {
			setSent(false);
		}
	}

	function stopTurn() {
		// The hook stops the turns it sent or picked up; one still waiting to begin is named here.
		if (pending?.id) agent.send(stopFrame(pending.id));
		void stop();
		setTurn("stopped");
	}

	// Send and Stop are one button, so that the focus stays on it when one becomes the other.
	const off = busy
		? // A turn the server did not name can be stopped once its reply begins.
			!answering && pending?.id === null
		: disabled || Boolean(closed) || !draft.trim();
	const pressedAt = useRef(Number.NEGATIVE_INFINITY);

	function onPress(event: MouseEvent<HTMLButtonElement>) {
		// The second press of a double one was meant for what the button did before the first.
		if (off || event.timeStamp - pressedAt.current < SECOND_PRESS_MS) return;
		pressedAt.current = event.timeStamp;
		if (busy) stopTurn();
		else void send();
	}

	function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
			event.preventDefault();
			void send();
		}
	}

	return (
		<>
			{/* Always there, so that what it comes to say is read out. */}
			<p role="status" className="sr-only">
				{heard}
			</p>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<section aria-label="Messages" className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6">
					{shown.length === 0 && (
						<p className="py-10 text-center text-sm text-muted-foreground">
							Write to {agentName} below.
						</p>
					)}
					<ActionContext value={ended !== null ? null : actions}>
						<ChooseContext value={disabled || ended !== null ? null : choose}>
							{shown.map((message, index) => (
								<Message
									key={message.id}
									message={message}
									agentName={agentName}
									members={members}
									first={index === 0}
									slug={slug}
									receiving={!closed && (isStreaming || isRecovering) && index === shown.length - 1}
								/>
							))}
						</ChooseContext>
					</ActionContext>
					{(waiting || progress !== null) && !closed && (
						<p className="text-sm text-muted-foreground" aria-live="polite">
							{progress ?? `${agentName} is thinking…`}
						</p>
					)}
					{isRecovering && (
						<p className="text-sm text-muted-foreground" aria-live="polite">
							Picking the reply back up…
						</p>
					)}
					{error && !closed && (
						<p
							role="alert"
							className="whitespace-pre-wrap break-words rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
						>
							{error.message}
						</p>
					)}
					{notSent && (
						<p role="status" className="text-sm text-muted-foreground">
							Your sign-in changed, so that message was not sent. It is back in the box below.
						</p>
					)}
					{ended === "signed-out" && (
						<p
							role="alert"
							className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
						>
							Your session has ended{closed?.refused ? ", so that message was not sent" : ""}.{" "}
							<Link
								to="/login"
								search={{ redirect: window.location.pathname }}
								className="font-medium underline underline-offset-2"
							>
								Sign in again
							</Link>{" "}
							to go on.
						</p>
					)}
					{ended === "no-access" && (
						<p
							role="alert"
							className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
						>
							You can no longer use this conversation
							{closed?.refused ? ", so that message was not sent" : ""}.{" "}
							<Link to="/" className="font-medium underline underline-offset-2">
								Go to your workspaces
							</Link>
						</p>
					)}
					<div ref={end} />
				</section>
			</div>
			<form onSubmit={send} className="shrink-0 border-t p-3 sm:p-4">
				<div className="mx-auto flex max-w-3xl items-end gap-2">
					<Textarea
						ref={box}
						aria-label={`Message ${agentName}`}
						value={draft}
						onChange={(event) => onDraftChange(event.target.value)}
						onKeyDown={onKeyDown}
						placeholder={disabled ? "This conversation cannot go on" : `Message ${agentName}`}
						disabled={disabled}
						// Still there to copy, with nowhere to send it.
						readOnly={ended !== null}
						rows={1}
						maxLength={100_000}
						// It grows with its text, so a choice put into it can be read whole before it is sent.
						className="field-sizing-content max-h-48 min-h-10 resize-none"
					/>
					<Button
						type="button"
						size="icon"
						variant={busy ? "outline" : "default"}
						onClick={onPress}
						// Held down, Enter would press it again and again.
						onKeyDown={(event) => event.repeat && event.preventDefault()}
						// Not `disabled`, which would take the focus from it: `onPress` refuses instead.
						aria-disabled={off}
						className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
						title={busy && off ? "It can be stopped once the reply begins" : undefined}
						aria-label={busy ? "Stop" : "Send"}
					>
						{busy ? <Square /> : <ArrowUp />}
					</Button>
				</div>
				{demo && (
					<p className="mx-auto mt-2 max-w-3xl text-xs text-muted-foreground">
						This is the demo: agents answer from a script, and nothing you write reaches a model.
					</p>
				)}
			</form>
		</>
	);
}

/**
 * A conversation's messages as it stored them, with nothing to write: a trigger's run is read on
 * its page, since no person had its conversation.
 */
export function Transcript({
	messages,
	agentName,
	members,
	triggerName = null,
}: {
	messages: readonly UIMessage[];
	agentName: string;
	members: readonly string[] | null;
	/** The trigger that began the conversation, for the card of a message that is not Track's. */
	triggerName?: string | null;
}) {
	return (
		<div className="space-y-6">
			{messages.map((message, index) => (
				<Message
					key={message.id}
					message={message}
					agentName={agentName}
					members={members}
					first={index === 0}
					triggerName={index === 0 ? triggerName : null}
				/>
			))}
		</div>
	);
}

function Message({
	message,
	agentName,
	members,
	first = false,
	triggerName = null,
	slug = null,
	receiving = false,
}: {
	message: UIMessage;
	agentName: string;
	members: readonly string[] | null;
	/** The conversation's first message, the only one a delivery's text is recognised in unmarked. */
	first?: boolean;
	triggerName?: string | null;
	/** The workspace's slug, for the link to a reply's run; none where runs are not linked. */
	slug?: string | null;
	/** Whether this reply is still arriving. */
	receiving?: boolean;
}) {
	const mine = message.role === "user";
	const text = message.parts
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
	const calls = toolCallsOf(message);
	const reasoning = reasoningOf(message);
	const runId = mine ? null : runIdOf(message);
	const changes = mine ? null : changesOf(message);
	const edgeRuns = edgeRunsOf(message);
	if (!text && !reasoning && calls.length === 0 && !changes) return null;
	if (mine) {
		// A delivery's message is an event, not something a person wrote. Ones stored before the
		// marker existed are recognised by their text.
		const marked = isMarkedTriggerMessage(message);
		const event = readTriggerMessage(text);
		if (event && (marked || first)) {
			return <TriggerCard message={event} triggerName={triggerName} />;
		}
		if (marked) return <TriggerText text={text} />;
	}
	return (
		<div className={cn("flex min-w-0", mine && "justify-end")}>
			<div
				className={cn(
					"min-w-0 max-w-[85%] text-sm leading-relaxed",
					mine
						? "rounded-2xl bg-muted px-4 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]"
						: "w-full",
				)}
			>
				{!mine && (
					<div className="mb-1 flex items-center justify-between gap-2">
						<p className="text-xs font-medium text-muted-foreground">{agentName}</p>
						{text && (
							<CopyButton
								text={text}
								label="Copy reply"
								className="size-6 opacity-60 hover:opacity-100"
							/>
						)}
					</div>
				)}
				{!mine && reasoning && (
					<details className="mb-2 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
						<summary className="cursor-pointer select-none font-medium">Reasoning</summary>
						<p className="mt-1.5 whitespace-pre-wrap">{reasoning}</p>
					</details>
				)}
				{calls.length > 0 && (
					<ul aria-label="Tools used" className="mb-2 flex flex-wrap gap-1.5">
						{calls.map((part) => {
							const edge = members && describeEdgeCall(part, members);
							if (edge)
								return (
									<EdgeCall
										key={part.toolCallId}
										{...edge}
										runId={edgeRuns.get(part.toolCallId) ?? null}
										slug={slug}
									/>
								);
							const Card = TOOL_CARDS.get(getToolName(part));
							if (Card) return <Card key={part.toolCallId} part={part} />;
							return <ToolCall key={part.toolCallId} part={part} />;
						})}
					</ul>
				)}
				{mine
					? text
					: text && (
							<Markdown parts receiving={receiving}>
								{text}
							</Markdown>
						)}
				{!mine && changes && <ChangesCard changes={changes} />}
				{!mine && slug && runId && <RunLine slug={slug} runId={runId} />}
			</div>
		</div>
	);
}

/**
 * What the turn changed in its repository, summed from the reply's changes part. Each
 * file opens to its diff as text — never HTML, since a diff is the repository's words, not
 * markup — and the server already left secrets out of it.
 */
function ChangesCard({ changes }: { changes: ChangesPartData }) {
	const added = changes.files.reduce((sum, file) => sum + file.added, 0);
	const deleted = changes.files.reduce((sum, file) => sum + file.deleted, 0);
	return (
		<div className="mb-2 rounded-lg border bg-card px-3 py-2 text-xs">
			<p className="font-medium text-muted-foreground">
				{changes.files.length} file{changes.files.length === 1 ? "" : "s"} changed · +{added} -
				{deleted}
				{changes.truncated ? " · diff truncated" : ""}
			</p>
			<ul className="mt-1.5 space-y-1">
				{changes.files.map((file) =>
					file.diff === "" ? (
						<li key={file.path} className="flex items-baseline gap-2">
							<span className="min-w-0 flex-1 truncate font-mono text-[11px]">{file.path}</span>
							<span className="shrink-0 text-muted-foreground">
								binary · +{file.added} -{file.deleted}
							</span>
						</li>
					) : (
						<li key={file.path}>
							<details>
								<summary className="flex cursor-pointer select-none items-baseline gap-2">
									<span className="min-w-0 flex-1 truncate font-mono text-[11px]">{file.path}</span>
									<span className="shrink-0 text-muted-foreground">
										+{file.added} -{file.deleted}
									</span>
								</summary>
								<pre className="mt-1 max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
									{file.diff}
								</pre>
							</details>
						</li>
					),
				)}
			</ul>
		</div>
	);
}

/** How often a reply's run is read again while it still runs. */
const RUN_POLL_MS = 2_000;

/** What the reply's run used, and the way to its page. */
function RunLine({ slug, runId }: { slug: string; runId: string }) {
	const [run, setRun] = useState<RunSummary | null | undefined>(undefined);
	useEffect(() => {
		let live = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const load = async () => {
			try {
				const summary = await runSummary({ data: { slug, runId } });
				if (!live) return;
				setRun(summary);
				// A reply mounts while its turn still streams, so its run's numbers move until it ends.
				if (summary?.status === "running") timer = setTimeout(() => void load(), RUN_POLL_MS);
			} catch {
				// A dropped request says nothing of the run: keep the last reading and try again.
				if (live) timer = setTimeout(() => void load(), RUN_POLL_MS);
			}
		};
		void load();
		return () => {
			live = false;
			if (timer !== undefined) clearTimeout(timer);
		};
	}, [slug, runId]);
	if (!run) return null;
	return (
		<p className="mt-1.5 text-xs text-muted-foreground">
			{run.steps} {run.steps === 1 ? "step" : "steps"} · {formatTokens(run.inputTokens)} in ·{" "}
			{formatTokens(run.outputTokens)} out
			{run.cost !== null && ` · ${formatCost(run.cost)}`}
			{replyEnding(run.status) && ` · ${replyEnding(run.status)}`}
			{" · "}
			<Link
				to="/$workspace/runs/$runId"
				params={{ workspace: slug, runId }}
				className="underline-offset-4 hover:underline"
			>
				View run
			</Link>
		</p>
	);
}

const CHIP =
	"inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs text-muted-foreground";

/**
 * A tool's own card, by the tool's name. A tool without one keeps the chip every tool had, so a
 * message stored before a card existed still draws. A Map, because a tool's name is a stored
 * message's text: "constructor" must not find a card.
 */
const TOOL_CARDS = new Map<string, ComponentType<{ part: ToolCallPart }>>([
	[PULL_REQUEST_TOOL, PullRequestCard],
]);

/** A tool the agent called. What it took and gave back stays out of view. */
function ToolCall({ part }: { part: ToolCallPart }) {
	const { server, tool, state } = describeToolCall(part);
	const target = describeToolTarget(part);
	const Icon = { running: LoaderCircle, done: Wrench, failed: CircleAlert }[state];

	return (
		<li
			className={cn(CHIP, state === "failed" && "border-destructive/40 text-destructive")}
			title={target?.full}
		>
			<Icon
				aria-hidden="true"
				className={cn("size-3 shrink-0", state === "running" && "animate-spin")}
			/>
			{server && (
				<>
					<span className="truncate">{server}</span>
					<span aria-hidden="true">·</span>
				</>
			)}
			<span className={cn("shrink-0 font-mono", !target && "truncate")}>{tool}</span>
			{target && <span className="truncate font-mono text-foreground">{target.label}</span>}
			{state === "failed" && <span className="sr-only">(failed)</span>}
		</li>
	);
}

const PULL_STATES: Record<"open" | "closed" | "merged", { label: string; className: string }> = {
	open: {
		label: "Open",
		className: "border-emerald-700/30 text-emerald-700 dark:text-emerald-400",
	},
	merged: {
		label: "Merged",
		className: "border-violet-700/30 text-violet-700 dark:text-violet-400",
	},
	closed: { label: "Closed", className: "text-muted-foreground" },
};

const CHECK_STATES: Record<
	"passed" | "failed" | "unverified" | "not run",
	{ label: string; className: string }
> = {
	passed: {
		label: "Checks passed",
		className: "border-emerald-700/30 text-emerald-700 dark:text-emerald-400",
	},
	failed: { label: "Checks failed", className: "border-destructive/40 text-destructive" },
	// Every check that ran passed, but nobody could tell that they ran on the pushed commit.
	unverified: {
		label: "Checks not verified",
		className: "border-amber-700/30 text-amber-700 dark:text-amber-400",
	},
	"not run": { label: "Checks could not run", className: "text-muted-foreground" },
};

/**
 * A call of `open_pull_request`, as a card: while it runs, a line that says so; when it fails, why
 * on hover; when it is done, the pull request with its title, repository, branch, files and lines,
 * state and link. A message stored before the card's fields were kept draws with what it has.
 */
function PullRequestCard({ part }: { part: ToolCallPart }) {
	const pull = describePullRequestCall(part);
	if (!pull) return <ToolCall part={part} />;
	const { state, pullRequest, error } = pull;
	const Icon = { running: LoaderCircle, done: GitPullRequestArrow, failed: CircleAlert }[state];
	const badge = pullRequest?.state ? PULL_STATES[pullRequest.state] : undefined;
	const checks = pullRequest?.checks ? CHECK_STATES[pullRequest.checks] : undefined;
	const where = pullRequest
		? [pullRequest.repository, pullRequest.branch].filter(Boolean).join(" · ")
		: "";
	const lines =
		pullRequest &&
		(pullRequest.additions !== undefined ||
			pullRequest.deletions !== undefined ||
			pullRequest.changedFiles !== undefined)
			? [
					pullRequest.additions !== undefined ? `+${pullRequest.additions}` : null,
					pullRequest.deletions !== undefined ? `-${pullRequest.deletions}` : null,
					pullRequest.changedFiles !== undefined
						? `${pullRequest.changedFiles} ${pullRequest.changedFiles === 1 ? "file" : "files"}`
						: null,
				]
					.filter(Boolean)
					.join(" · ")
			: "";
	return (
		<li
			className={cn(
				"w-full min-w-0 basis-full rounded-lg border bg-card px-3 py-2 text-xs",
				state === "failed" && "border-destructive/40",
			)}
			title={error ?? undefined}
		>
			<div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
				<Icon
					aria-hidden="true"
					className={cn(
						"size-3 shrink-0",
						state === "running" && "animate-spin",
						state === "done" && "text-emerald-700 dark:text-emerald-400",
					)}
				/>
				<span className="truncate">
					{state === "running"
						? "Opening a pull request"
						: state === "failed" || !pullRequest
							? "Could not open a pull request"
							: `${pullRequest.opened ? "Opened" : "Pushed to"} pull request #${pullRequest.number}`}
				</span>
				{(badge || checks || pullRequest?.draft) && (
					<span className="ml-auto flex shrink-0 items-center gap-1">
						{checks && (
							<span
								className={cn(
									"rounded border px-1.5 py-px text-[10px] font-medium",
									checks.className,
								)}
							>
								{checks.label}
							</span>
						)}
						{pullRequest?.draft && (
							<span className="rounded border border-amber-700/30 px-1.5 py-px text-[10px] font-medium text-amber-700 dark:text-amber-400">
								Draft
							</span>
						)}
						{badge && (
							<span
								className={cn(
									"rounded border px-1.5 py-px text-[10px] font-medium",
									badge.className,
								)}
							>
								{badge.label}
							</span>
						)}
					</span>
				)}
			</div>
			{state === "done" && pullRequest && (
				<div className="mt-1.5 min-w-0 text-sm">
					<a
						href={pullRequest.url}
						target="_blank"
						rel="noreferrer"
						className="block truncate font-medium text-foreground underline-offset-4 hover:underline"
					>
						{pullRequest.title ?? `Pull request #${pullRequest.number}`}
					</a>
					{where && <p className="truncate text-xs text-muted-foreground">{where}</p>}
					{lines && <p className="text-xs text-muted-foreground">{lines}</p>}
				</div>
			)}
			{state === "failed" && <span className="sr-only">(failed)</span>}
		</li>
	);
}

/** What a call over a team's edge did, before the member it went to, as it went. */
const EDGE_CALLS: Record<TeamEdgeKind, Record<CallState, string>> = {
	delegate: { running: "Delegating to", done: "Delegated to", failed: "Could not delegate to" },
	ask: { running: "Asking", done: "Asked", failed: "Could not ask" },
	report: { running: "Reporting to", done: "Reported to", failed: "Could not report to" },
};

const EDGE_ICONS = { delegate: Forward, ask: MessageCircleQuestionMark, report: Send };

/**
 * A call over one of the team's edges: its kind and the member it went to. The words it carried
 * stay out of view, as a tool's do; a finished one opens to the member's answer, as Markdown,
 * and to the run it started. Why it failed shows on hover, and the model says it too.
 */
function EdgeCall({
	edge,
	member,
	state,
	error,
	answer,
	runId,
	slug,
}: {
	edge: TeamEdgeKind;
	member: string;
	state: CallState;
	error: string | null;
	answer: string | null;
	/** The run the call started, when the reply's parts name it. */
	runId: string | null;
	/** The workspace's slug, for the link to the run's page; none where runs are not linked. */
	slug: string | null;
}) {
	const Icon =
		state === "running" ? LoaderCircle : state === "failed" ? CircleAlert : EDGE_ICONS[edge];
	const label = (
		<>
			<Icon
				aria-hidden="true"
				className={cn(
					"size-3 shrink-0",
					state === "running" && "animate-spin",
					state === "done" && EDGE_STYLES[edge].className,
				)}
			/>
			<span className="truncate">
				{EDGE_CALLS[edge][state]}{" "}
				<span className={cn("font-medium", state !== "failed" && "text-foreground")}>{member}</span>
			</span>
		</>
	);
	const opens = state === "done" && (answer !== null || (runId !== null && slug !== null));
	if (!opens) {
		return (
			<li
				className={cn(CHIP, state === "failed" && "border-destructive/40 text-destructive")}
				title={error ?? undefined}
			>
				{label}
			</li>
		);
	}
	return (
		<li className="w-full min-w-0 basis-full rounded-lg border bg-card px-3 py-2 text-xs">
			<details>
				<summary className="flex cursor-pointer select-none items-center gap-1.5 text-muted-foreground">
					{label}
				</summary>
				<div className="mt-2 space-y-2">
					{answer !== null && <Markdown>{answer}</Markdown>}
					{runId !== null && slug !== null && (
						<Link
							to="/$workspace/runs/$runId"
							params={{ workspace: slug, runId }}
							className="text-muted-foreground underline-offset-4 hover:underline"
						>
							View run
						</Link>
					)}
				</div>
			</details>
		</li>
	);
}
