import type { OwnConnections } from "#/server/auth/own-connections";

/** What stays connected with a person's own account or token, and where to disconnect it. */
export function OwnConnectionsList({
	found,
	isMe,
}: {
	found: OwnConnections | "failed";
	isMe: boolean;
}) {
	const whose = isMe ? "your" : "their";
	if (found === "failed") {
		return (
			<span className="mt-3 block">
				Connections made with {whose} own accounts or tokens could not be listed. Check GitLab,
				GitHub and MCP before you continue.
			</span>
		);
	}
	const lines = [
		...found.gitlab.map((name) => `GitLab: ${name} (disconnect in Settings, GitLab)`),
		...found.mcp.map((name) => `MCP sign-in: ${name} (disconnect on the MCP page)`),
		...found.github.map((name) => `GitHub App on ${name} (disconnect in Settings, GitHub)`),
	];
	if (lines.length === 0) return null;
	return (
		<span className="mt-3 block">
			These use {whose} own account or token and stay connected until someone disconnects them:
			{lines.map((line) => (
				<span key={line} className="mt-1 block font-medium text-foreground">
					{line}
				</span>
			))}
		</span>
	);
}
