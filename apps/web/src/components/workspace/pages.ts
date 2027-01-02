import {
	Activity,
	BookOpen,
	Bot,
	Boxes,
	Brain,
	FolderGit2,
	KeyRound,
	Layers,
	LayoutDashboard,
	Library,
	MessagesSquare,
	Network,
	Plug,
	Settings,
	Workflow,
	Wrench,
} from "lucide-react";

/** The workspace's pages, in the menu's order. The search on Ctrl K offers the same ones. */
export const PAGES = [
	{ to: "/$workspace", label: "Overview", icon: LayoutDashboard },
	{ to: "/$workspace/projects", label: "Projects", icon: Boxes },
	{ to: "/$workspace/repositories", label: "Repositories", icon: FolderGit2 },
	{ to: "/$workspace/wiki", label: "Wiki", icon: BookOpen },
	{ to: "/$workspace/agents", label: "Agents", icon: Bot },
	{ to: "/$workspace/teams", label: "Teams", icon: Network },
	{ to: "/$workspace/flows", label: "Flows", icon: Workflow },
	{ to: "/$workspace/chat", label: "Chat", icon: MessagesSquare },
	{ to: "/$workspace/runs", label: "Runs", icon: Activity },
	{ to: "/$workspace/memory", label: "Memory", icon: Brain },
	{ to: "/$workspace/library", label: "Library", icon: Library },
	{ to: "/$workspace/mcp", label: "MCP", icon: Plug },
	{ to: "/$workspace/mcp-calls", label: "MCP calls", icon: Wrench },
	{ to: "/$workspace/environment", label: "Environment", icon: KeyRound },
	{ to: "/$workspace/setups", label: "Setups", icon: Layers },
	{ to: "/$workspace/settings", label: "Settings", icon: Settings },
] as const;

/** The pages a workspace has on this deployment: Flows only where they are turned on. */
export function pagesOf({ flows }: { flows: boolean }) {
	return PAGES.filter(({ to }) => flows || to !== "/$workspace/flows");
}

/** The tabs of the Settings page, with other words people look for them by. */
export const SETTINGS_TABS = [
	{ to: "/$workspace/settings/members", label: "Members", words: ["people", "roles", "invite"] },
	{ to: "/$workspace/settings/github", label: "GitHub", words: ["connect", "app"] },
	{ to: "/$workspace/settings/gitlab", label: "GitLab", words: ["connect"] },
	{ to: "/$workspace/settings/models", label: "Models", words: ["key", "provider", "spending"] },
	{ to: "/$workspace/settings/telemetry", label: "Telemetry", words: ["traces", "export"] },
	{ to: "/$workspace/settings/workspace", label: "Workspace", words: ["name", "delete"] },
	{ to: "/$workspace/settings/audit", label: "Audit log", words: ["history", "changes"] },
] as const;
