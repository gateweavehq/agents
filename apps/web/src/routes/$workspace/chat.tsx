import { createFileRoute, Link, Outlet, useParams } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { RelativeTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { getChats } from "#/lib/chat";
import { cn } from "#/lib/utils";

export const Route = createFileRoute("/$workspace/chat")({
	loader: ({ params }) => getChats({ data: params.workspace }),
	component: ChatLayout,
});

/**
 * The caller's conversations beside the open one. Below 1024 px the menu leaves no room for both:
 * there it is one or the other, with the start of a new conversation below the list.
 */
function ChatLayout() {
	const data = Route.useLoaderData();
	const { workspace } = Route.useParams();
	const open = useParams({ strict: false, select: (params) => params.conversationId });
	const conversations = data?.conversations ?? [];

	return (
		<div className={cn("flex h-full min-h-0", !open && "max-lg:block max-lg:overflow-y-auto")}>
			<aside
				aria-label="Conversations"
				className={cn(
					"w-full shrink-0 flex-col max-lg:border-b lg:flex lg:w-72 lg:border-r",
					open ? "hidden" : "flex",
				)}
			>
				<div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3">
					<h1 className="text-sm font-medium">Chat</h1>
					<Button asChild size="sm" variant="ghost">
						<Link to="/$workspace/chat" params={{ workspace }} hash="new">
							<Plus />
							New
						</Link>
					</Button>
				</div>
				<nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
					{conversations.length === 0 ? (
						<p className="p-3 text-sm text-muted-foreground">
							Your conversations with agents and teams appear here. Nobody else sees them.
						</p>
					) : (
						conversations.map((conversation) => (
							<Link
								key={conversation.id}
								to="/$workspace/chat/$conversationId"
								params={{ workspace, conversationId: conversation.id }}
								className="block rounded-md px-3 py-2 text-sm hover:bg-accent"
								activeProps={{ className: "bg-accent" }}
							>
								<span className="block truncate font-medium">
									{conversation.title ?? "New conversation"}
								</span>
								<span className="block truncate text-xs text-muted-foreground">
									{conversation.teamId === null
										? `${conversation.agentName}${conversation.agentRemoved ? " (removed)" : ""}`
										: `${conversation.teamName ?? "A deleted team"} (team)`}{" "}
									· <RelativeTime at={conversation.updatedAt} />
								</span>
							</Link>
						))
					)}
				</nav>
			</aside>
			<div className="flex min-w-0 flex-1 flex-col">
				<Outlet />
			</div>
		</div>
	);
}
