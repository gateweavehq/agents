import { createServerFn } from "@tanstack/react-start";
import { workspaceSlug, zodShapedValidator } from "#/lib/validator";

export type NamedKind =
	| "agent"
	| "repository"
	| "project"
	| "team"
	| "asset"
	| "setup"
	| "conversation";

/** Something the search can go to. */
export interface Named {
	kind: NamedKind;
	id: string;
	name: string;
	/** Where an agent is, what kind a library entry has, or who a conversation is with. */
	hint?: string;
}

/**
 * The names the search looks through: all of the workspace's, and the caller's own conversations.
 * Nothing else about them is sent.
 */
export const getNames = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<Named[] | null> => {
		const { currentMember } = await import("#/server/access");
		const member = await currentMember(slug);
		if (!member) return null;
		const { registryFor } = await import("#/server/registry");
		const registry = registryFor(member.membership);
		const [agents, repositories, projects, teams, library, setups, conversations] =
			await Promise.all([
				registry.listAgents(),
				registry.listRepositories(),
				registry.listProjects(),
				registry.listTeams(),
				registry.listLibrary(),
				registry.listSetups(),
				registry.listConversations(member.user.id),
			]);
		const places = new Map(repositories.map(({ id, owner, name }) => [id, `${owner}/${name}`]));
		return [
			...agents.map(({ id, name, repositoryId }): Named => {
				const hint = repositoryId === null ? undefined : places.get(repositoryId);
				return { kind: "agent", id, name, ...(hint && { hint }) };
			}),
			...repositories.map(
				({ id }): Named => ({ kind: "repository", id, name: places.get(id) ?? "" }),
			),
			...projects.map(({ id, name }): Named => ({ kind: "project", id, name })),
			...teams.map(({ team }): Named => ({ kind: "team", id: team.id, name: team.name })),
			...library.map(
				({ asset }): Named => ({ kind: "asset", id: asset.id, name: asset.name, hint: asset.kind }),
			),
			...setups.map(({ setup }): Named => ({ kind: "setup", id: setup.id, name: setup.name })),
			// One without a message has no title yet, and is reached from Chat.
			...conversations.flatMap(({ id, title, teamName, agentName }): Named[] =>
				title === null
					? []
					: [{ kind: "conversation", id, name: title, hint: teamName ?? agentName }],
			),
		];
	});
