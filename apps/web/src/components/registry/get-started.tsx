import { Link } from "@tanstack/react-router";
import { Button } from "#/components/ui/button";

const FORMATS = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".cursor/rules", "skills", "MCP servers"];

/**
 * What a workspace without repositories shows on its overview. Two routes lead on from here, and
 * the first needs no repository: a model, an agent and a chat, as the quickstart goes. Connecting
 * GitHub or GitLab is the longer one, so it may not be the only thing a new workspace offers.
 */
export function GetStarted({
	slug,
	admin,
	agents,
}: {
	slug: string;
	admin: boolean;
	/** How many agents the workspace has. Without repositories, all are run by Gateweave. */
	agents: number;
}) {
	const params = { workspace: slug };

	return (
		<div className="space-y-4">
			<section aria-labelledby="start-agent" className="space-y-3 rounded-lg border p-6">
				<h2 id="start-agent" className="text-sm font-medium">
					{agents === 0 ? "Talk to an agent" : "Chat with your agents"}
				</h2>
				<p className="text-sm text-muted-foreground">
					{agents > 0
						? "Agents run by Gateweave answer in Chat, with the workspace's model keys or Workers AI."
						: admin
							? "This needs no repository. Choose a model in Settings: a key for Anthropic, OpenAI or Google, or Workers AI where this server offers it. Then define an agent on the Agents page and chat with it."
							: "This needs no repository. Once an owner or admin defines an agent run by Gateweave, you can chat with it."}
				</p>
				<div className="flex flex-wrap gap-2">
					{admin && agents === 0 && (
						<>
							<Button asChild size="sm">
								<Link to="/$workspace/settings/models" params={params}>
									Choose a model
								</Link>
							</Button>
							<Button asChild size="sm" variant="outline">
								<Link to="/$workspace/agents" params={params}>
									Define an agent
								</Link>
							</Button>
						</>
					)}
					<Button asChild size="sm" variant={admin && agents === 0 ? "outline" : "default"}>
						<Link to="/$workspace/chat" params={params}>
							Open Chat
						</Link>
					</Button>
				</div>
			</section>
			<section aria-labelledby="start-repositories" className="space-y-3 rounded-lg border p-6">
				<h2 id="start-repositories" className="text-sm font-medium">
					No repositories yet
				</h2>
				<p className="text-sm text-muted-foreground">
					Connect GitHub or GitLab and choose repositories. Gateweave Agents reads the agent
					configuration in each one and lists it here, and reads it again on every push to the
					default branch.
				</p>
				<ul className="flex flex-wrap gap-2">
					{FORMATS.map((format) => (
						<li key={format} className="rounded-md bg-muted px-2 py-1 font-mono text-xs">
							{format}
						</li>
					))}
				</ul>
				{admin ? (
					<div className="flex flex-wrap gap-2">
						<Button asChild size="sm" variant="outline">
							<Link to="/$workspace/settings/github" params={params}>
								Connect GitHub
							</Link>
						</Button>
						<Button asChild size="sm" variant="outline">
							<Link to="/$workspace/settings/gitlab" params={params}>
								Connect GitLab
							</Link>
						</Button>
					</div>
				) : (
					<p className="text-sm text-muted-foreground">
						An owner or admin can connect GitHub or GitLab.
					</p>
				)}
			</section>
		</div>
	);
}
