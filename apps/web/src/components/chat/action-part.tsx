/**
 * The button an agent may put in its reply. It never acts by itself: it opens our confirmation,
 * which says in our own words what the checked values will do, and only the dialog's button acts,
 * with the person's own rights. The server checks them as for any other call.
 */
import type { ChatPageName } from "@gateweave/agents-model/chat-parts";
import type { ActionProps } from "@gateweave/ui/catalog";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "#/components/ui/button";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { PAGES } from "#/components/workspace/pages";
import { startChat } from "#/lib/chat";
import type { Actions } from "./action-context";

const PAGE_PATHS: Record<ChatPageName, (typeof PAGES)[number]["to"]> = {
	overview: "/$workspace",
	projects: "/$workspace/projects",
	repositories: "/$workspace/repositories",
	wiki: "/$workspace/wiki",
	agents: "/$workspace/agents",
	teams: "/$workspace/teams",
	chat: "/$workspace/chat",
	runs: "/$workspace/runs",
	memory: "/$workspace/memory",
	library: "/$workspace/library",
	mcp: "/$workspace/mcp",
	"mcp-calls": "/$workspace/mcp-calls",
	environment: "/$workspace/environment",
	setups: "/$workspace/setups",
	settings: "/$workspace/settings",
};

/**
 * The button for a checked action, or null when its target cannot be told for certain: an agent
 * that is not in this workspace, or a name that more than one of its agents has.
 */
export function actionPart({ label, description, target }: ActionProps, { slug, agents }: Actions) {
	const shown = { label, description };
	if (target.type === "open_page") {
		const to = PAGE_PATHS[target.page];
		const name = PAGES.find((page) => page.to === to)?.label ?? target.page;
		return <OpenPage {...shown} slug={slug} to={to} name={name} />;
	}
	const [agent, another] = agents.filter((each) => each.name === target.agent);
	if (!agent || another) return null;
	return <StartChat {...shown} slug={slug} agentId={agent.id} name={agent.name} />;
}

function StartChat({
	slug,
	agentId,
	name,
	...shown
}: {
	label: string;
	description: string;
	slug: string;
	agentId: string;
	name: string;
}) {
	const navigate = useNavigate();
	const router = useRouter();
	const [conversationId, setConversationId] = useState<string | null>(null);

	return (
		<Confirmed
			{...shown}
			title="Start a chat?"
			confirmLabel="Start chat"
			sends={`Starts a new chat with the agent “${name}” in this workspace. No message is sent to it.`}
			run={async () => {
				const conversation = await startChat({ data: { slug, agentId } });
				setConversationId(conversation.id);
				// The list beside the chat shows the new conversation.
				await router.invalidate();
			}}
			done={
				conversationId && (
					<>
						Chat with {name} started.{" "}
						<button
							type="button"
							className="underline underline-offset-2"
							onClick={() =>
								navigate({
									to: "/$workspace/chat/$conversationId",
									params: { workspace: slug, conversationId },
								})
							}
						>
							Open it
						</button>
					</>
				)
			}
		/>
	);
}

function OpenPage({
	slug,
	to,
	name,
	...shown
}: {
	label: string;
	description: string;
	slug: string;
	to: (typeof PAGES)[number]["to"];
	name: string;
}) {
	const navigate = useNavigate();

	return (
		<Confirmed
			{...shown}
			title="Open a page?"
			confirmLabel="Open page"
			sends={`Opens the ${name} page of this workspace. Nothing is changed.`}
			run={() => navigate({ to, params: { workspace: slug } })}
			done={null}
		/>
	);
}

/** The agent's button and line, our confirmation, and what came of it. */
function Confirmed({
	label,
	description,
	title,
	confirmLabel,
	sends,
	run,
	done,
}: {
	label: string;
	description: string;
	title: string;
	confirmLabel: string;
	sends: string;
	run: () => Promise<unknown>;
	done: ReactNode;
}) {
	const [asking, setAsking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Set before the first wait, so a second click in the same moment finds it.
	const sending = useRef(false);

	async function confirm() {
		if (sending.current) return;
		sending.current = true;
		setError(null);
		try {
			await run();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : "Something went wrong");
		} finally {
			sending.current = false;
		}
	}

	return (
		<div data-pattern="action" className="space-y-2 rounded-lg border bg-card p-3 text-sm">
			<p>{description}</p>
			<Button
				type="button"
				size="sm"
				variant="outline"
				className="h-auto max-w-full whitespace-normal py-1.5"
				disabled={Boolean(done)}
				onClick={() => setAsking(true)}
			>
				{label}
			</Button>
			{done && <p role="status">{done}</p>}
			{error && (
				<p role="alert" className="text-destructive">
					{error}
				</p>
			)}
			{asking && (
				<ConfirmDialog
					title={title}
					confirmLabel={confirmLabel}
					onConfirm={confirm}
					onClose={() => setAsking(false)}
				>
					{sends}
				</ConfirmDialog>
			)}
		</div>
	);
}
