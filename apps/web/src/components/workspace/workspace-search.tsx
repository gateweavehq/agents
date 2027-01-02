import { useNavigate } from "@tanstack/react-router";
import {
	Bot,
	Boxes,
	FolderGit2,
	Layers,
	Library,
	type LucideIcon,
	MessagesSquare,
	Network,
	Settings,
	SquarePen,
	UserPlus,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getNames, type Named, type NamedKind } from "#/lib/names";
import { isAdmin, useMyRole, useWorkspace } from "./context";
import { pagesOf, SETTINGS_TABS } from "./pages";
import { SearchDialog, type SearchEntry } from "./search-dialog";

const KINDS: { kind: NamedKind; heading: string; icon: LucideIcon }[] = [
	{ kind: "agent", heading: "Agents", icon: Bot },
	{ kind: "conversation", heading: "Your chats", icon: MessagesSquare },
	{ kind: "repository", heading: "Repositories", icon: FolderGit2 },
	{ kind: "project", heading: "Projects", icon: Boxes },
	{ kind: "team", heading: "Teams", icon: Network },
	{ kind: "asset", heading: "Library", icon: Library },
	{ kind: "setup", heading: "Setups", icon: Layers },
];

/** Agents' search: its pages and settings, what one can start, and everything with a name. */
export function WorkspaceSearch({ onClose }: { onClose: () => void }) {
	const navigate = useNavigate();
	const { slug, demo, flows } = useWorkspace();
	const admin = isAdmin(useMyRole());
	const params = { workspace: slug };
	const [names, setNames] = useState<Named[] | "loading" | "failed">("loading");

	useEffect(() => {
		let gone = false;
		// Another workspace's names would lead to pages that this one does not have.
		setNames("loading");
		getNames({ data: slug }).then(
			(found) => !gone && setNames(found ?? "failed"),
			() => !gone && setNames("failed"),
		);
		return () => {
			gone = true;
		};
	}, [slug]);

	function goTo({ kind, id }: Named) {
		switch (kind) {
			case "agent":
				return navigate({ to: "/$workspace/agents/$agentId", params: { ...params, agentId: id } });
			case "repository":
				return navigate({
					to: "/$workspace/repositories/$repositoryId",
					params: { ...params, repositoryId: id },
				});
			case "project":
				return navigate({
					to: "/$workspace/projects/$projectId",
					params: { ...params, projectId: id },
				});
			case "team":
				return navigate({ to: "/$workspace/teams/$teamId", params: { ...params, teamId: id } });
			case "asset":
				return navigate({ to: "/$workspace/assets/$assetId", params: { ...params, assetId: id } });
			case "setup":
				return navigate({ to: "/$workspace/setups/$setupId", params: { ...params, setupId: id } });
			case "conversation":
				return navigate({
					to: "/$workspace/chat/$conversationId",
					params: { ...params, conversationId: id },
				});
		}
	}

	const actions: SearchEntry[] = [
		{
			id: "new-chat",
			label: "New chat",
			icon: SquarePen,
			keywords: ["start", "conversation", "message"],
			run: () => void navigate({ to: "/$workspace/chat", params }),
		},
	];
	if (admin)
		actions.push({
			id: "create-agent",
			label: "Create agent",
			icon: Bot,
			keywords: ["new", "add"],
			run: () => void navigate({ to: "/$workspace/agents", params, search: { open: "agent" } }),
		});
	if (admin && !demo)
		actions.push({
			id: "invite",
			label: "Invite people",
			icon: UserPlus,
			keywords: ["member", "add", "new"],
			run: () =>
				void navigate({ to: "/$workspace/settings/members", params, search: { invite: true } }),
		});

	return (
		<SearchDialog
			placeholder="Search or go to…"
			description="Go to a page, an agent, a repository or anything else with a name, or start something."
			note={
				names === "loading"
					? "Loading names…"
					: names === "failed"
						? "Names could not be loaded. Pages still work."
						: undefined
			}
			groups={[
				{ heading: "Start", entries: actions },
				{
					heading: "Pages",
					entries: pagesOf({ flows }).map((page) => ({
						id: page.to,
						label: page.label,
						icon: page.icon,
						keywords: ["go to"],
						run: () => void navigate({ to: page.to, params }),
					})),
				},
				{
					heading: "Settings",
					whenTyped: true,
					entries: SETTINGS_TABS.map((tab) => ({
						id: tab.to,
						label: tab.label,
						icon: Settings,
						keywords: ["settings", ...tab.words],
						run: () => void navigate({ to: tab.to, params }),
					})),
				},
				...KINDS.map(({ kind, heading, icon }) => ({
					heading,
					whenTyped: true,
					entries: (Array.isArray(names) ? names : [])
						.filter((named) => named.kind === kind)
						.map((named) => ({
							id: `${kind}-${named.id}`,
							label: named.name,
							icon,
							...(named.hint && { hint: named.hint }),
							run: () => void goTo(named),
						})),
				})),
			]}
			onClose={onClose}
		/>
	);
}
