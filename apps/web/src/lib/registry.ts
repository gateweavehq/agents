import {
	type Agent,
	type AgentDetail,
	type ApplyOutcome,
	type AssetDetail,
	type AssetKind,
	agentDefinitionInput,
	agentDefinitionUpdate,
	agentPinInput,
	type CheckContinuationSettings,
	checkContinuationSettings,
	isKeyedProvider,
	type LibraryEntry,
	libraryEditInput,
	libraryTarget,
	type McpCheck,
	type McpServerEntry,
	type McpServerInput,
	MODEL_PROVIDERS,
	mcpServerEditInput,
	mcpServerInput,
	newTeamInput,
	type Overview,
	type Project,
	type ProjectDetail,
	type ProviderModel,
	projectInput,
	type Repository,
	type RepositoryDetail,
	type ReviewGatePass,
	type RunnableAgent,
	type RunUsage,
	repositoryChecksInput,
	reviewContinuationReviewers,
	type Setup,
	type SetupDetail,
	type SetupEntry,
	type SetupRuntime,
	sandboxOfferTo,
	setupInput,
	setupPins,
	type Team,
	type TeamDetail,
	type TeamEntry,
	teamGraphInput,
	teamInput,
	writtenAssetInput,
} from "@gateweave/agents-model";
import {
	array,
	boolean,
	gtValue,
	integer,
	length,
	maxLength,
	minLength,
	minValue,
	object,
	picklist,
	pipe,
	record,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import { changedFields, hostOf } from "#/lib/audit-events";
import { CHANGED_ELSEWHERE } from "#/lib/check-continuation";
import type { FirstStepsFacts } from "#/lib/first-steps";
import { saveChecksWithAudit } from "#/lib/repository-checks-audit";
import { rowId, rowOf, workspaceSlug, zodShapedValidator } from "#/lib/validator";
import type { FileDiff } from "#/lib/version-diff";
import type { McpOAuthHealth } from "#/server/mcp-health";

/** A version or a count from 1. */
const positive = pipe(integer(), gtValue(0));
/** At most a thousand row ids. */
const rowIds = pipe(array(rowId), maxLength(1000));

export const providerInput = object({ slug: workspaceSlug, provider: picklist(MODEL_PROVIDERS) });
export const assetReadInput = object({
	slug: workspaceSlug,
	assetId: rowId,
	version: v.optional(positive),
});
export const projectRepositoriesInput = object({
	slug: workspaceSlug,
	projectId: rowId,
	repositoryIds: rowIds,
});
export const versionDiffInput = object({
	slug: workspaceSlug,
	assetId: rowId,
	from: positive,
	to: positive,
});
export const readyMadeSetupInput = object({
	slug: workspaceSlug,
	setup: pipe(string(), minLength(1), maxLength(100)),
	addresses: v.optional(
		record(pipe(string(), maxLength(200)), pipe(string(), maxLength(2000))),
		() => ({}),
	),
});
export const setupRepositoryInput = object({
	slug: workspaceSlug,
	setupId: rowId,
	repositoryId: rowId,
});
export const agentChecksInput = object({ slug: workspaceSlug, agentIds: v.optional(rowIds) });
export const autoAcceptInput = object({ slug: workspaceSlug, autoAccept: boolean() });
export const toolPinAcceptInput = object({
	slug: workspaceSlug,
	assetId: rowId,
	version: positive,
	pendingDigest: pipe(string(), length(64)),
});

/** The registry of the workspace `slug`, or null if the caller may not see the workspace. */
async function registryOf(slug: string) {
	const { currentMember } = await import("#/server/access");
	const member = await currentMember(slug);
	if (!member) return null;
	const { registryFor } = await import("#/server/registry");
	return registryFor(member.membership);
}

/**
 * For changes only owners and admins may make: the registry of the workspace `slug`, and what
 * records a change in its audit log once the change is made.
 */
async function managedOf(slug: string) {
	const { currentMember } = await import("#/server/access");
	const { isAdmin } = await import("#/lib/roles");
	const member = await currentMember(slug);
	if (!member || !isAdmin(member.membership.role)) throw new Error("Only admins can do this");
	const [{ registryFor }, { auditFor }] = await Promise.all([
		import("#/server/registry"),
		import("#/server/audit"),
	]);
	return {
		registry: registryFor(member.membership),
		audit: auditFor(member),
		userId: member.user.id,
		sessionCreatedAt: member.sessionCreatedAt,
		workspaceId: member.membership.workspaceId,
	};
}

/** The registry of the workspace `slug`, for changes only owners and admins may make. */
async function managedRegistryOf(slug: string) {
	return (await managedOf(slug)).registry;
}

/** What an edit to an agent run by Gateweave can change. */
const AGENT_FIELDS = [
	"provider",
	"model",
	"instructions",
	"environment",
	"mcpServers",
	"sandbox",
	"repository",
	"engine",
	"memory",
	"files",
	"allowedTargets",
	"anyTarget",
] as const;

function agentChanges(before: AgentDetail, after: AgentDetail): string[] {
	const named = changedFields(before.agent, after.agent, ["name", "description"]);
	if (!before.definition || !after.definition) return named;
	return [...named, ...changedFields(before.definition, after.definition, AGENT_FIELDS)];
}

/** The span of time the Overview sums the workspace's runs over. */
const USAGE_PERIOD = 30 * 24 * 60 * 60 * 1000;

/**
 * How much the registry holds, which runtimes each repository uses, and what the agents run by
 * Gateweave used lately.
 */
export const getOverview = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(
		async ({
			data: slug,
		}): Promise<{
			counts: Overview;
			repositories: Repository[];
			usage: RunUsage;
			firstSteps: FirstStepsFacts;
		} | null> => {
			const { currentMember } = await import("#/server/access");
			const member = await currentMember(slug);
			if (!member) return null;
			const { workspaceId } = member.membership;
			const [{ registryFor }, { offersWorkersAi }, { deploymentReviewGate }, { env }] =
				await Promise.all([
					import("#/server/registry"),
					import("#/server/workers-ai"),
					import("#/server/review-gate"),
					import("cloudflare:workers"),
				]);
			const registry = registryFor(member.membership);
			const [{ projects, repositories, agents, assets }, list, usage, own, keys, chats, triggers] =
				await Promise.all([
					registry.overview(),
					registry.listRepositories(),
					registry.runUsage(Date.now() - USAGE_PERIOD),
					registry.listRunnableAgents(),
					registry.listProviderKeys(),
					registry.listConversations(member.user.id),
					registry.listTriggers(),
				]);
			const offersReview =
				deploymentReviewGate(env).passed !== null && sandboxOfferTo(env, workspaceId) === "offered";
			return {
				counts: { projects, repositories, agents, assets },
				repositories: list,
				usage,
				firstSteps: {
					hasModels: keys.length > 0 || offersWorkersAi(workspaceId),
					hasAgent: own.length > 0,
					// A conversation gets its title from the first message.
					hasChatted: chats.some((chat) => chat.title !== null),
					hasRepository: list.length > 0,
					hasScanned: list.some((repository) => repository.scannedAt !== null),
					hasReview: offersReview
						? triggers.some((trigger) => trigger.pullRequest && trigger.active)
						: null,
				},
			};
		},
	);

export const getRepositories = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<Repository[] | null> => {
		const registry = await registryOf(slug);
		return registry ? registry.listRepositories() : null;
	});

export const getRepository = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(rowOf("repositoryId")))
	.handler(async ({ data }): Promise<RepositoryDetail | null> => {
		const registry = await registryOf(data.slug);
		return registry ? registry.getRepository(data.repositoryId) : null;
	});

/** Every agent, with the repositories they are in. */
export const getAgents = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(
		async ({
			data: slug,
		}): Promise<{
			agents: Agent[];
			repositories: Repository[];
			/** The replay gate this deployment goes by: no passed run offers no review setup. */
			reviewGate: ReviewGatePass | null;
		} | null> => {
			const registry = await registryOf(slug);
			if (!registry) return null;
			const [agents, repositories, { env }, { deploymentReviewGate }] = await Promise.all([
				registry.listAgents(),
				registry.listRepositories(),
				import("cloudflare:workers"),
				import("#/server/review-gate"),
			]);
			return { agents, repositories, reviewGate: deploymentReviewGate(env).passed };
		},
	);

export const getAgent = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(rowOf("agentId")))
	.handler(async ({ data }): Promise<AgentDetail | null> => {
		const registry = await registryOf(data.slug);
		return registry ? registry.getAgent(data.agentId) : null;
	});

const RELOAD_AGENT = "Reload this page and reopen the agent before saving.";

/** What the agent page sends to define an agent, to save a whole edit, and to move one pin. */
export const agentCreateInput = object({ slug: workspaceSlug, agent: agentDefinitionInput });
export const agentUpdateInput = object({
	slug: workspaceSlug,
	agentId: rowId,
	agent: agentDefinitionUpdate,
	// zod's `error` on the number was every problem's message, the whole-number check's included.
	expectedRevision: pipe(integer(RELOAD_AGENT), minValue(0, RELOAD_AGENT)),
});
export const agentPinMoveInput = object({
	slug: workspaceSlug,
	agentId: rowId,
	pin: agentPinInput,
});

/** Defines an agent run by Gateweave. */
export const createAgent = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(agentCreateInput))
	.handler(async ({ data }): Promise<Agent> => {
		const { registry, audit } = await managedOf(data.slug);
		const agent = await registry.createAgent(data.agent);
		await audit({
			action: "agent.created",
			target: { type: "agent", id: agent.id, label: agent.name },
			detail: {
				provider: data.agent.provider,
				model: data.agent.model,
				...(data.agent.allowedTargets.length > 0 && {
					allowedTargetCount: data.agent.allowedTargets.length,
				}),
				...(data.agent.anyTarget && { anyTarget: true }),
			},
		});
		return agent;
	});

function changedTargets(values: string[], previous: string[]): string[] {
	const known = new Set(previous);
	const changed = values.filter((value) => !known.has(value));
	return changed.length <= 10
		? changed
		: [...changed.slice(0, 10), `and ${changed.length - 10} more`];
}

export const updateAgent = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(agentUpdateInput))
	.handler(async ({ data }): Promise<Agent> => {
		const { registry, audit } = await managedOf(data.slug);
		const before = await registry.getAgent(data.agentId);
		const agent = await registry.updateAgent(data.agentId, data.agent, data.expectedRevision);
		if (!agent) throw new Error("Agent not found");
		const after = await registry.getAgent(data.agentId);
		const fields = before && after ? agentChanges(before, after) : [];
		if (fields.length > 0) {
			await audit({
				action: "agent.updated",
				target: { type: "agent", id: agent.id, label: agent.name },
				detail: {
					fields,
					...(fields.includes("allowedTargets") &&
						before?.definition &&
						after?.definition && {
							allowedTargetCount: after.definition.allowedTargets.length,
							addedTargets: changedTargets(
								after.definition.allowedTargets,
								before.definition.allowedTargets,
							),
							removedTargets: changedTargets(
								before.definition.allowedTargets,
								after.definition.allowedTargets,
							),
						}),
					...(fields.includes("anyTarget") && {
						previousAnyTarget: before?.definition?.anyTarget ?? false,
						anyTarget: data.agent.anyTarget,
					}),
				},
			});
		}
		return agent;
	});

/**
 * Moves one pin of an agent to another version of its asset. Unlike `updateAgent` it takes only
 * the pin, so a page that shows an agent need not send the agent back, and cannot send it back
 * short of a field.
 */
export const moveAgentPin = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(agentPinMoveInput))
	.handler(async ({ data }): Promise<Agent> => {
		const { registry, audit } = await managedOf(data.slug);
		const moved = await registry.moveAgentPin(data.agentId, data.pin);
		if (!moved) throw new Error("Agent not found");
		if (moved.from !== moved.version) {
			await audit({
				action: "agent.updated",
				target: { type: "agent", id: moved.agent.id, label: moved.agent.name },
				// The one field an edit would name, and which pin went where.
				detail: {
					fields: [moved.field],
					asset: moved.asset,
					from: moved.from,
					version: moved.version,
				},
			});
		}
		return moved.agent;
	});

const agentAction = zodShapedValidator(rowOf("agentId"));

export const pauseAgent = createServerFn({ method: "POST" })
	.validator(agentAction)
	.handler(async ({ data }) => {
		const { registry, audit, userId } = await managedOf(data.slug);
		const pause = await registry.pauseAgent(data.agentId, userId);
		if (!pause) throw new Error("Agent not found");
		if (pause.changed)
			await audit({
				action: "agent.paused",
				target: { type: "agent", id: data.agentId, label: pause.name },
			});
	});

export const resumeAgent = createServerFn({ method: "POST" })
	.validator(agentAction)
	.handler(async ({ data }) => {
		const { registry, audit, sessionCreatedAt } = await managedOf(data.slug);
		const { requireFreshSession } = await import("#/server/access");
		await requireFreshSession(sessionCreatedAt);
		const before = await registry.getAgent(data.agentId);
		if (!before) throw new Error("Agent not found");
		if (await registry.resumeAgent(data.agentId))
			await audit({
				action: "agent.resumed",
				target: { type: "agent", id: data.agentId, label: before.agent.name },
			});
	});

export const removeAgent = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("agentId")))
	.handler(async ({ data }): Promise<void> => {
		const { registry, audit } = await managedOf(data.slug);
		const before = await registry.getAgent(data.agentId);
		await registry.removeAgent(data.agentId);
		if (before) {
			await audit({
				action: "agent.removed",
				target: { type: "agent", id: before.agent.id, label: before.agent.name },
			});
		}
	});

/** Every team, with the agents that can lead a new one. */
export const getTeams = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(
		async ({ data: slug }): Promise<{ teams: TeamEntry[]; agents: RunnableAgent[] } | null> => {
			const registry = await registryOf(slug);
			if (!registry) return null;
			const [teams, agents] = await Promise.all([
				registry.listTeams(),
				registry.listRunnableAgents(),
			]);
			return { teams, agents };
		},
	);

/** A team, with the agents and teams that could join it. */
export const getTeam = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(rowOf("teamId")))
	.handler(
		async ({
			data,
		}): Promise<{ detail: TeamDetail; agents: RunnableAgent[]; teams: TeamEntry[] } | null> => {
			const registry = await registryOf(data.slug);
			if (!registry) return null;
			const [detail, agents, teams] = await Promise.all([
				registry.getTeam(data.teamId),
				registry.listRunnableAgents(),
				registry.listTeams(),
			]);
			return detail && { detail, agents, teams };
		},
	);

/** What the team pages send to make a team, to rename one, and to set who is in it. */
export const teamCreateInput = object({ slug: workspaceSlug, team: newTeamInput });
export const teamUpdateInput = object({ slug: workspaceSlug, teamId: rowId, team: teamInput });
export const teamGraphSetInput = object({
	slug: workspaceSlug,
	teamId: rowId,
	graph: teamGraphInput,
});

export const createTeam = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(teamCreateInput))
	.handler(async ({ data }): Promise<Team> => {
		const { registry, audit } = await managedOf(data.slug);
		const team = await registry.createTeam(data.team);
		await audit({
			action: "team.created",
			target: { type: "team", id: team.id, label: team.name },
		});
		return team;
	});

export const updateTeam = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(teamUpdateInput))
	.handler(async ({ data }): Promise<Team> => {
		const { registry, audit } = await managedOf(data.slug);
		const before = await registry.getTeam(data.teamId);
		const team = await registry.updateTeam(data.teamId, data.team);
		if (!team) throw new Error("Team not found");
		const fields = before ? changedFields(before.team, team, ["name", "description"]) : [];
		if (fields.length > 0) {
			await audit({
				action: "team.updated",
				target: { type: "team", id: team.id, label: team.name },
				detail: { fields },
			});
		}
		return team;
	});

export const deleteTeam = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("teamId")))
	.handler(async ({ data }): Promise<void> => {
		const { registry, audit } = await managedOf(data.slug);
		const before = await registry.getTeam(data.teamId);
		await registry.deleteTeam(data.teamId);
		if (before) {
			await audit({
				action: "team.deleted",
				target: { type: "team", id: before.team.id, label: before.team.name },
			});
		}
	});

/** Gives a team exactly these members, edges and lead. */
export const setTeamGraph = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(teamGraphSetInput))
	.handler(async ({ data }): Promise<Team> => {
		const { registry, audit } = await managedOf(data.slug);
		const team = await registry.setTeamGraph(data.teamId, data.graph);
		if (!team) throw new Error("Team not found");
		await audit({
			action: "team.updated",
			target: { type: "team", id: team.id, label: team.name },
			detail: { fields: ["members"] },
		});
		return team;
	});

/**
 * The models the workspace's key for `provider` can use, to choose an agent's model from. For
 * Workers AI, the models the server's own token can use.
 */
export const getModels = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(providerInput))
	.handler(async ({ data }): Promise<ProviderModel[]> => {
		const registry = await managedRegistryOf(data.slug);
		if (!isKeyedProvider(data.provider)) {
			// Workers AI has no workspace key: the server lists its models with its own token.
			const { workersAiModels } = await import("#/server/workers-ai");
			return workersAiModels();
		}
		const models = await registry.listModels(data.provider);
		if ("status" in models) throw new Error(models.message);
		return models;
	});

export const getAsset = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(assetReadInput))
	.handler(async ({ data }): Promise<AssetDetail | null> => {
		const registry = await registryOf(data.slug);
		return registry ? registry.getAsset(data.assetId, data.version) : null;
	});

/**
 * Queues a scan of one repository that reads it even if nothing was pushed, for after the
 * adapters learn something new. Any member may ask; a scan only reads.
 */
export const scanRepository = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("repositoryId")))
	.handler(async ({ data }): Promise<boolean> => {
		const registry = await registryOf(data.slug);
		if (!registry) throw new Error("Workspace not found");
		return (await registry.requestScans([data.repositoryId], true)) > 0;
	});

/**
 * Gives a repository exactly these checks: the commands `open_pull_request` runs on an
 * agent's work there before it pushes it. They run on a machine and decide what a pull request
 * says of itself, so only owners and admins set them, and the audit log keeps who changed them
 * and how many there were, before and after. Not the commands: the log keeps no free text, and
 * what ran is in each pull request.
 */
/** What an admin sends to save a repository's checks. */
export const repositoryChecksSaveInput = object({
	slug: workspaceSlug,
	repositoryId: rowId,
	checks: repositoryChecksInput,
});

export const setRepositoryChecks = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(repositoryChecksSaveInput))
	.handler(async ({ data }): Promise<string[]> => {
		const { registry, audit, workspaceId } = await managedOf(data.slug);
		const { latestRepositoryChecksDigest } = await import("#/server/audit");
		const checks = await saveChecksWithAudit(
			data.checks,
			() => registry.setRepositoryChecks(data.repositoryId, data.checks),
			() => latestRepositoryChecksDigest(workspaceId, data.repositoryId),
			(set, digest) =>
				audit({
					action: "repository.checksSet",
					target: { type: "repository", id: data.repositoryId, label: set.repository },
					detail: { checks: set.checks.length, before: set.before.length, digest },
				}),
		);
		if (!checks) throw new Error("Repository not found");
		return checks;
	});

/** What the owner sends to grant or revoke review continuation for one repository. */
export const reviewContinuationConsentInput = strictObject({
	slug: workspaceSlug,
	repositoryId: rowId,
	reviewers: reviewContinuationReviewers,
});

/** An empty list revokes the workspace owner's consent for this repository. */
export const setReviewContinuationConsent = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(reviewContinuationConsentInput))
	.handler(async ({ data }): Promise<boolean> => {
		const { demoEnabled, OFF_IN_DEMO } = await import("#/server/demo/mode");
		if (demoEnabled()) throw new Error(OFF_IN_DEMO);
		const { currentMember } = await import("#/server/access");
		const member = await currentMember(data.slug);
		if (!member) throw new Error("Workspace not found");
		if (member.membership.role !== "owner") throw new Error("Only owners can do this");
		const [{ registryFor }, { connectionToken, findInstallation }] = await Promise.all([
			import("#/server/registry"),
			import("#/server/github/installations"),
		]);
		const registry = registryFor(member.membership);
		const binding = await registry.reviewContinuationRepository(data.repositoryId);
		if (!binding) throw new Error("GitHub repository connection not found");
		const linked = await findInstallation(binding.installationId);
		if (
			!linked ||
			linked.workspaceId !== member.membership.workspaceId ||
			connectionToken(linked) !== binding.connection
		)
			throw new Error("GitHub repository connection changed");
		const current = await currentMember(data.slug);
		if (
			current?.membership.role !== "owner" ||
			current.membership.workspaceId !== member.membership.workspaceId ||
			current.membership.jurisdiction !== member.membership.jurisdiction ||
			current.user.id !== member.user.id
		)
			throw new Error("Workspace ownership changed");
		if (!(await registry.setReviewContinuationConsent(binding, data.reviewers, current.user.id)))
			throw new Error("Review continuation consent or repository connection changed");
		return true;
	});

/** What an admin sends to allow or stop continuing a repository's pull requests after a check. */
export const checkContinuationInput = strictObject({
	slug: workspaceSlug,
	repositoryId: rowId,
	settings: checkContinuationSettings,
	/** The revision the form was loaded with; null when nothing had been saved. */
	revision: v.nullable(rowId),
});

/**
 * A repository's opt-in as any member of the workspace may read it, and whether this deployment
 * starts turns at all. Null for a repository that is not a connected GitHub one of the workspace.
 */
export const getCheckContinuation = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(rowOf("repositoryId")))
	.handler(
		async ({
			data,
		}): Promise<{
			on: boolean;
			settings: CheckContinuationSettings | null;
			revision: string | null;
		} | null> => {
			const registry = await registryOf(data.slug);
			if (!registry) return null;
			const found = await registry.checkContinuationRepository(data.repositoryId);
			if (!found) return null;
			const { env } = await import("cloudflare:workers");
			const { CHECK_CONTINUATION } = env as { CHECK_CONTINUATION?: string };
			return {
				on: CHECK_CONTINUATION === "on",
				settings: found.settings,
				revision: found.optInRevision,
			};
		},
	);

/**
 * An admin's standing opt-in (AGT-221), off unless given: which checks count, and how many turns a
 * pull request may get. Saving it starts nothing.
 */
export const setCheckContinuation = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(checkContinuationInput))
	.handler(async ({ data }): Promise<boolean> => {
		const { demoEnabled, OFF_IN_DEMO } = await import("#/server/demo/mode");
		if (demoEnabled()) throw new Error(OFF_IN_DEMO);
		const { registry, audit, workspaceId } = await managedOf(data.slug);
		const binding = await registry.checkContinuationRepository(data.repositoryId);
		if (!binding) throw new Error("GitHub repository connection not found");
		const { connectionToken, findInstallation } = await import("#/server/github/installations");
		const linked = await findInstallation(binding.installationId);
		if (
			!linked ||
			linked.workspaceId !== workspaceId ||
			connectionToken(linked) !== binding.connection
		)
			throw new Error("GitHub repository connection changed");
		// Asked again: an admin who lost the role meanwhile changes nothing.
		const current = await managedOf(data.slug);
		if (current.workspaceId !== workspaceId) throw new Error("Only admins can do this");
		const { settings: _, ...observed } = binding;
		// The registry writes only over the revision observed here, so this holds at the write too.
		if (observed.optInRevision !== data.revision) {
			throw new Error(CHANGED_ELSEWHERE);
		}
		const label = await current.registry.setCheckContinuation(
			observed,
			data.settings,
			current.userId,
		);
		if (label === null) throw new Error("The setting or the repository connection changed");
		await audit({
			action: "repository.checkContinuationSet",
			target: { type: "repository", id: data.repositoryId, label },
			// Never the checks' names: the log keeps no free text.
			detail: {
				enabled: data.settings.enabled,
				checks: data.settings.checks.length,
				maxTurnsPerPr: data.settings.maxTurnsPerPr,
			},
		});
		return true;
	});

/** Every project, with the repositories they can be given. */
export const getProjects = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(
		async ({ data: slug }): Promise<{ projects: Project[]; repositories: Repository[] } | null> => {
			const registry = await registryOf(slug);
			if (!registry) return null;
			const [projects, repositories] = await Promise.all([
				registry.listProjects(),
				registry.listRepositories(),
			]);
			return { projects, repositories };
		},
	);

export const getProject = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(rowOf("projectId")))
	.handler(async ({ data }): Promise<ProjectDetail | null> => {
		const registry = await registryOf(data.slug);
		return registry ? registry.getProject(data.projectId) : null;
	});

/** What the projects page sends to make a project and to rename one. */
export const projectCreateInput = object({ slug: workspaceSlug, project: projectInput });
export const projectUpdateInput = object({
	slug: workspaceSlug,
	projectId: rowId,
	project: projectInput,
});

export const createProject = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(projectCreateInput))
	.handler(async ({ data }): Promise<Project> => {
		const registry = await managedRegistryOf(data.slug);
		return registry.createProject(data.project);
	});

export const updateProject = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(projectUpdateInput))
	.handler(async ({ data }): Promise<Project> => {
		const registry = await managedRegistryOf(data.slug);
		const project = await registry.updateProject(data.projectId, data.project);
		if (!project) throw new Error("Project not found");
		return project;
	});

export const deleteProject = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("projectId")))
	.handler(async ({ data }): Promise<void> => {
		const { registry, audit } = await managedOf(data.slug);
		const before = await registry.getProject(data.projectId);
		const deleted = await registry.deleteProject(data.projectId);
		if (deleted && before) {
			await audit({
				action: "project.deleted",
				target: { type: "project", id: before.project.id, label: before.project.name },
			});
		}
	});

/** Gives a project exactly these repositories. */
export const setProjectRepositories = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(projectRepositoriesInput))
	.handler(async ({ data }): Promise<Project> => {
		const registry = await managedRegistryOf(data.slug);
		const project = await registry.setProjectRepositories(data.projectId, data.repositoryIds);
		if (!project) throw new Error("Project not found");
		return project;
	});

export const getLibrary = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<LibraryEntry[] | null> => {
		const registry = await registryOf(slug);
		return registry ? registry.listLibrary() : null;
	});

/** What the library pages send to add a repository asset, to write an asset, and to edit one. */
export const libraryAddInput = object({
	slug: workspaceSlug,
	assetId: rowId,
	target: libraryTarget,
});
export const libraryWriteInput = object({ slug: workspaceSlug, asset: writtenAssetInput });
export const libraryEditFormInput = object({ slug: workspaceSlug, edit: libraryEditInput });

/** Copies a repository asset into the library. Returns the library asset's id. */
export const addToLibrary = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(libraryAddInput))
	.handler(async ({ data }): Promise<string> => {
		const registry = await managedRegistryOf(data.slug);
		return registry.addToLibrary(data.assetId, data.target);
	});

export const removeFromLibrary = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("assetId")))
	.handler(async ({ data }): Promise<void> => {
		const { registry, audit } = await managedOf(data.slug);
		const before = await registry.getAsset(data.assetId);
		await registry.removeFromLibrary(data.assetId);
		if (before) {
			await audit({
				action: "library.removed",
				target: { type: "asset", id: before.asset.id, label: before.asset.name },
				detail: { kind: before.asset.kind },
			});
		}
	});

/** Creates a library asset from text typed in the app. Returns its id. */
export const createLibraryAsset = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(libraryWriteInput))
	.handler(async ({ data }): Promise<string> => {
		const registry = await managedRegistryOf(data.slug);
		return registry.createLibraryAsset(data.asset);
	});

/** Saves new text for a library asset's files. Returns the version it is at now. */
export const editLibraryAsset = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(libraryEditFormInput))
	.handler(async ({ data }): Promise<number> => {
		const registry = await managedRegistryOf(data.slug);
		return registry.editLibraryAsset(data.edit);
	});

export const mcpServerCreateInput = object({ slug: workspaceSlug, server: mcpServerInput });
export const mcpServerEditFormInput = object({ slug: workspaceSlug, server: mcpServerEditInput });

/** Adds a remote MCP server to the library from its settings. Returns its id. */
export const createMcpServer = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(mcpServerCreateInput))
	.handler(async ({ data }): Promise<string> => {
		const { registry, audit } = await managedOf(data.slug);
		const assetId = await registry.createMcpServer(data.server);
		await audit({
			action: "mcpServer.created",
			target: { type: "mcpServer", id: assetId, label: data.server.name },
			detail: { host: hostOf(data.server.url) },
		});
		return assetId;
	});

/** Saves a library MCP server's settings as its next version. Returns the version it is at now. */
export const editMcpServer = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(mcpServerEditFormInput))
	.handler(async ({ data }): Promise<number> => {
		const { registry, audit } = await managedOf(data.slug);
		const version = await registry.editMcpServer(data.server);
		const edited = await registry.getAsset(data.server.assetId);
		await audit({
			action: "mcpServer.edited",
			target: { type: "mcpServer", id: data.server.assetId, label: edited?.asset.name ?? null },
			detail: { host: hostOf(data.server.url) },
		});
		return version;
	});

/**
 * The settings of a library MCP server's current version, for its form: each header's variable
 * written as a reference again. Null for one the form cannot hold, such as a local command.
 */
export const getMcpSettings = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(rowOf("assetId")))
	.handler(async ({ data }): Promise<Omit<McpServerInput, "name"> | null> => {
		const registry = await registryOf(data.slug);
		const detail = await registry?.getAsset(data.assetId);
		if (detail?.asset.kind !== "mcp-server" || detail.asset.repositoryId !== null) {
			return null;
		}
		const { readMcpConnection } = await import("@gateweave/agents-adapters");
		const reading = readMcpConnection(detail.version.files);
		if (!reading.ok || reading.connection.transport === "stdio") return null;
		const { transport, url, headers } = reading.connection;
		return {
			transport,
			url,
			headers: headers.map(({ name, value }) => ({
				name,
				value: typeof value === "string" ? value : `${value.prefix}\${${value.variable}}`,
			})),
		};
	});

/** The files that differ between two versions of an asset, as line diffs. */
export const getVersionDiff = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(versionDiffInput))
	.handler(async ({ data }): Promise<FileDiff[] | null> => {
		const registry = await registryOf(data.slug);
		if (!registry) return null;
		const [from, to] = await Promise.all([
			registry.getAssetVersion(data.assetId, data.from),
			registry.getAssetVersion(data.assetId, data.to),
		]);
		if (!from || !to) return null;
		// Imported here so the diff library stays out of the browser bundle.
		const { diffFiles } = await import("#/lib/version-diff");
		return diffFiles(from.files, to.files);
	});

/** Every setup, with how many assets it pins and how many have updates. */
export const getSetups = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<SetupEntry[] | null> => {
		const registry = await registryOf(slug);
		return registry ? registry.listSetups() : null;
	});

export const getSetup = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(rowOf("setupId")))
	.handler(async ({ data }): Promise<SetupDetail | null> => {
		const registry = await registryOf(data.slug);
		return registry ? registry.getSetup(data.setupId) : null;
	});

/** What the setup pages send to make a setup, to save one, and to pin its assets. */
export const setupCreateInput = object({ slug: workspaceSlug, setup: setupInput });
export const setupUpdateInput = object({ slug: workspaceSlug, setupId: rowId, setup: setupInput });
export const setupPinsSetInput = object({ slug: workspaceSlug, setupId: rowId, pins: setupPins });

export const createSetup = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(setupCreateInput))
	.handler(async ({ data }): Promise<Setup> => {
		const { registry, audit } = await managedOf(data.slug);
		const setup = await registry.createSetup(data.setup);
		await audit({
			action: "setup.created",
			target: { type: "setup", id: setup.id, label: setup.name },
		});
		return setup;
	});

/** A ready-made setup, as the Setups page lists it. */
export interface ReadyMadeSummary {
	slug: string;
	name: string;
	description: string | null;
	runtimes: SetupRuntime[];
	assets: { kind: AssetKind; name: string }[];
	/** The MCP servers whose address whoever adds it gives, since each install has its own. */
	addresses: { server: string; label: string; example: string }[];
}

/** The setups that ship with the app, for any member to see. */
export const getReadyMadeSetups = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<ReadyMadeSummary[] | null> => {
		const registry = await registryOf(slug);
		if (!registry) return null;
		const { readyMadeSetups } = await import("#/server/ready-made");
		return readyMadeSetups().map(({ slug: folder, setup }) => ({
			slug: folder,
			name: setup.name,
			description: setup.description,
			runtimes: setup.runtimes,
			assets: setup.assets.map(({ kind, name }) => ({ kind, name })),
			addresses: setup.addresses,
		}));
	});

/**
 * Adds a ready-made setup to the workspace and returns the new setup's id. `addresses` gives, by
 * server name, the address of each MCP server the setup asks for.
 */
export const addReadyMadeSetup = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(readyMadeSetupInput))
	.handler(async ({ data }): Promise<string> => {
		const { registry, audit } = await managedOf(data.slug);
		const { importInputOf, readyMadeSetups } = await import("#/server/ready-made");
		const { withAddresses } = await import("@gateweave/agents-adapters");
		const found = readyMadeSetups().find((candidate) => candidate.slug === data.setup);
		if (!found) throw new Error("There is no such ready-made setup");
		const answered = withAddresses(found.setup, data.addresses);
		if (!answered.ok) throw new Error(answered.problems.join(". "));
		const setupId = await registry.importSetup(
			importInputOf({ slug: found.slug, setup: answered.setup }),
		);
		await audit({
			action: "setup.created",
			target: { type: "setup", id: setupId, label: answered.setup.name },
			detail: { readyMade: found.slug },
		});
		return setupId;
	});

export const updateSetup = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(setupUpdateInput))
	.handler(async ({ data }): Promise<Setup> => {
		const { registry, audit } = await managedOf(data.slug);
		const before = await registry.getSetup(data.setupId);
		const setup = await registry.updateSetup(data.setupId, data.setup);
		if (!setup) throw new Error("Setup not found");
		const fields = before
			? changedFields(before.setup, setup, ["name", "description", "runtimes"])
			: [];
		if (fields.length > 0) {
			await audit({
				action: "setup.updated",
				target: { type: "setup", id: setup.id, label: setup.name },
				detail: { fields },
			});
		}
		return setup;
	});

export const deleteSetup = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("setupId")))
	.handler(async ({ data }): Promise<void> => {
		const { registry, audit } = await managedOf(data.slug);
		const before = await registry.getSetup(data.setupId);
		await registry.deleteSetup(data.setupId);
		if (before) {
			await audit({
				action: "setup.deleted",
				target: { type: "setup", id: before.setup.id, label: before.setup.name },
			});
		}
	});

/**
 * Opens a pull request that writes the setup into a repository, or gives the open one a new
 * commit. The pull request links back to the setup's page.
 */
export const applySetup = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(setupRepositoryInput))
	.handler(async ({ data }): Promise<ApplyOutcome> => {
		const { registry, audit } = await managedOf(data.slug);
		const { appOrigin } = await import("#/server/origin");
		const path = `/${encodeURIComponent(data.slug)}/setups/${encodeURIComponent(data.setupId)}`;
		const outcome = await registry.applySetup(
			data.setupId,
			data.repositoryId,
			`${appOrigin()}${path}`,
		);
		if (outcome.status === "refused") throw new Error(outcome.message);
		// Opening or updating a pull request is a change in the repository; the rest are not.
		if (outcome.status === "opened" || outcome.status === "updated") {
			const [setup, repository] = await Promise.all([
				registry.getSetup(data.setupId),
				registry.getRepository(data.repositoryId),
			]);
			await audit({
				action: "setup.applied",
				target: { type: "setup", id: data.setupId, label: setup?.setup.name ?? null },
				detail: {
					repository: repository
						? `${repository.repository.owner}/${repository.repository.name}`
						: null,
					pullRequest: outcome.status,
				},
			});
		}
		return outcome;
	});

/** Gives a setup exactly these library assets, each pinned to a version. */
export const setSetupAssets = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(setupPinsSetInput))
	.handler(async ({ data }): Promise<Setup> => {
		const { registry, audit } = await managedOf(data.slug);
		const setup = await registry.setSetupAssets(data.setupId, data.pins);
		if (!setup) throw new Error("Setup not found");
		await audit({
			action: "setup.updated",
			target: { type: "setup", id: setup.id, label: setup.name },
			detail: { fields: ["assets"] },
		});
		return setup;
	});

/** The library's MCP servers, with their last check and the agents that pin each. */
export const getMcpServers = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<McpServerEntry[] | null> => {
		const { currentMember } = await import("#/server/access");
		const member = await currentMember(slug);
		if (!member) return null;
		const [{ registryFor }, { db }, { memberNames }] = await Promise.all([
			import("#/server/registry"),
			import("#/server/auth"),
			import("#/server/workspaces"),
		]);
		const { workspaceId } = member.membership;
		const [servers, names] = await Promise.all([
			registryFor(member.membership).listMcpServers(),
			memberNames(db, workspaceId),
		]);
		// OAuth connections and accepted pins are shown by members' names, not their user ids.
		return servers.map((server) => ({
			...server,
			toolPins: server.toolPins.map((pin) => ({
				...pin,
				acceptedBy: pin.acceptedBy ? (names.get(pin.acceptedBy) ?? "A former member") : null,
			})),
			oauth: server.oauth
				? {
						...server.oauth,
						connectedBy: names.get(server.oauth.connectedBy) ?? "A former member",
					}
				: null,
		}));
	});

/** Checks only this workspace's current OAuth connections when a page needs their state. */
export const getMcpOAuthHealth = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(agentChecksInput))
	.handler(async ({ data }): Promise<McpOAuthHealth[] | null> => {
		const registry = await registryOf(data.slug);
		if (!registry) return null;
		const [
			{
				cacheableHealthResult,
				checkOAuthHealth,
				currentMissingCredentials,
				healthAgentId,
				waitForHealthLease,
			},
			{ checkMcpServer, RegistryOAuthProvider },
			{ waitUntil },
		] = await Promise.all([
			import("#/server/mcp-health"),
			import("@gateweave/agents-runtime"),
			import("cloudflare:workers"),
		]);
		const servers = await registry.listMcpServers();
		return checkOAuthHealth(
			servers,
			async (assetId, signal) => {
				const entry = servers.find((server) => server.asset.id === assetId);
				const agentId = healthAgentId(entry, data.agentIds);
				const claim = await waitForHealthLease(
					async () => await registry.mcpHealthClaim(assetId, agentId),
					signal,
					async (claim) => {
						if (claim.kind === "claimed") await registry.mcpHealthRelease(assetId, claim.lease);
					},
				);
				if (!claim) return { ok: false, error: "Timed out", kind: "temporary" as const };
				if (claim.kind === "cached") {
					return claim.state === "connected"
						? { ok: true as const, tools: [], checkedAt: claim.checkedAt }
						: {
								ok: false as const,
								error: claim.reason ?? "Could not check",
								kind:
									claim.state === "needs-reconnecting"
										? ("sign-in-again" as const)
										: ("temporary" as const),
								checkedAt: claim.checkedAt,
							};
				}
				const claimed = claim.kind === "claimed" ? claim : undefined;
				let result: Awaited<ReturnType<typeof checkMcpServer>>;
				let checkedUrl: string | undefined;
				const beforeTokens = (await registry.mcpOAuthOpen(assetId).catch(() => null))?.tokens;
				try {
					const target =
						beforeTokens === null ? null : await registry.mcpCheckTarget(assetId, agentId);
					checkedUrl = target && "url" in target ? target.url : undefined;
					result =
						beforeTokens === null
							? { ok: false, error: "Needs reconnecting", kind: "sign-in-again" }
							: target
								? await checkMcpServer(
										target,
										(id) => new RegistryOAuthProvider(registry, id, { healthCheck: true }),
										signal,
									)
								: {
										ok: false as const,
										error: "It could not be reached",
										kind: "temporary" as const,
									};
				} catch {
					result = {
						ok: false as const,
						error: "It could not be reached",
						kind: "temporary" as const,
					};
				}
				let completed = false;
				let checkedAt: number | undefined;
				try {
					const after = await registry.mcpOAuthOpen(assetId);
					const afterTokens = after?.tokens;
					if (!cacheableHealthResult(beforeTokens, afterTokens, result))
						return currentMissingCredentials(checkedUrl, after?.serverUrl, afterTokens, result)
							? result
							: { ok: false, error: "Could not check", kind: "temporary" as const };
					checkedAt = Date.now();
					completed = await registry.mcpHealthComplete(
						assetId,
						{
							state: result.ok
								? "connected"
								: result.kind === "sign-in-again"
									? "needs-reconnecting"
									: "could-not-check",
							...(!result.ok ? { reason: result.error } : {}),
						},
						claimed?.generation ?? 0,
						claimed?.lease ?? "",
						checkedAt,
						agentId,
					);
				} finally {
					if (claimed) await registry.mcpHealthRelease(assetId, claimed.lease);
				}
				// A changed connection makes this probe's result stale, even for this caller.
				if (!completed) return { ok: false, error: "Could not check", kind: "temporary" as const };
				return { ...result, checkedAt };
			},
			{ agentIds: data.agentIds, hold: (work) => waitUntil(work) },
		);
	});

/** Forgets a library MCP server's OAuth connection. Owners and admins only. */
export const disconnectMcpServer = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("assetId")))
	.handler(async ({ data }): Promise<boolean> => {
		const { registry, audit } = await managedOf(data.slug);
		const disconnected = await registry.mcpOAuthDisconnect(data.assetId);
		if (disconnected) {
			const server = await registry.getAsset(data.assetId);
			await audit({
				action: "mcpServer.disconnected",
				target: { type: "mcpServer", id: data.assetId, label: server?.asset.name ?? null },
			});
		}
		return disconnected;
	});

/** A pin through an RPC boundary, without the disposable marker the stub adds. */
const plainPin = (pin: {
	version: number;
	tools: { name: string; description: string; inputSchema: string; outputSchema: string | null }[];
	acceptedAt: number;
	acceptedBy: string | null;
	pending: {
		tools: {
			name: string;
			description: string;
			inputSchema: string;
			outputSchema: string | null;
		}[];
		checkedAt: number;
	} | null;
}) => ({
	version: pin.version,
	tools: pin.tools.map((tool) => ({ ...tool })),
	acceptedAt: pin.acceptedAt,
	acceptedBy: pin.acceptedBy,
	pending: pin.pending
		? { tools: pin.pending.tools.map((tool) => ({ ...tool })), checkedAt: pin.pending.checkedAt }
		: null,
});

/**
 * Connects to an MCP server with the environment set of an agent that pins it, lists its tools
 * and keeps the result as its last check. The headers exist in this request's memory alone: only
 * the recorded check, which holds no header value, goes back to the browser.
 */
export const checkMcpServer = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("assetId")))
	.handler(async ({ data }): Promise<McpCheck> => {
		const { registry, userId } = await managedOf(data.slug);
		const target = await registry.mcpCheckTarget(data.assetId);
		if (!target) throw new Error("That MCP server is not in the library");
		const { checkMcpServer: check, RegistryOAuthProvider } = await import(
			"@gateweave/agents-runtime"
		);
		// A server connected through OAuth signs in with its connection, which may refresh.
		const oauth = (assetId: string) => new RegistryOAuthProvider(registry, assetId, {});
		const recorded = await registry.recordMcpCheck(
			data.assetId,
			await check(target, oauth),
			userId,
		);
		if (!recorded) throw new Error("That MCP server is not in the library");
		return recorded;
	});

/** The workspace's policy for changed MCP tool definitions. */
export const getMcpToolPolicy = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }) => {
		const { currentMember } = await import("#/server/access");
		const member = await currentMember(slug);
		if (!member) return null;
		const [{ registryFor }, { db }, { memberNames }] = await Promise.all([
			import("#/server/registry"),
			import("#/server/auth"),
			import("#/server/workspaces"),
		]);
		const [policy, names] = await Promise.all([
			registryFor(member.membership).getMcpToolPolicy(),
			memberNames(db, member.membership.workspaceId),
		]);
		return {
			autoAccept: policy.autoAccept,
			setBy: policy.setAt === 0 ? "" : (names.get(policy.setBy) ?? "A former member"),
			setAt: policy.setAt,
		};
	});

/** Sets whether changed MCP tool definitions are accepted automatically. Owners and admins only. */
export const setMcpToolPolicy = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(autoAcceptInput))
	.handler(async ({ data }) => {
		const { registry, audit, userId, workspaceId } = await managedOf(data.slug);
		const set = await registry.setMcpToolPolicy(data.autoAccept, userId);
		const policy = { autoAccept: set.autoAccept, setBy: set.setBy, setAt: set.setAt };
		await audit({
			action: "mcpServer.toolPolicySet",
			target: { type: "workspace", id: workspaceId, label: null },
			detail: { autoAccept: data.autoAccept },
		});
		return policy;
	});

/** Accepts the changed tool definitions waiting on one version of an MCP server. */
export const acceptMcpToolPin = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(toolPinAcceptInput))
	.handler(async ({ data }) => {
		const { registry, userId } = await managedOf(data.slug);
		const pin = await registry.acceptMcpToolPin(
			data.assetId,
			data.version,
			data.pendingDigest,
			userId,
		);
		if (!pin)
			throw new Error("Those tools changed since this page loaded. Refresh and review them again.");
		return plainPin(pin);
	});

// Rules on MCP tool calls. Every one of these is for owners and admins alone (`managedOf`):
// a member never reads a rule's conditions, on this or any other surface.

const toolRuleConditionInput = object({
	pointer: pipe(string(), maxLength(256)),
	operator: picklist([
		"exists",
		"not_exists",
		"equals",
		"not_equals",
		"contains",
		"not_contains",
		"prefix",
		"not_prefix",
	]),
	value: v.optional(v.any()),
});

const toolRuleInput = object({
	agentId: v.nullable(rowId),
	serverAssetId: v.nullable(rowId),
	toolName: v.nullable(pipe(string(), minLength(1), maxLength(200))),
	effect: picklist(["refuse", "allow", "limit"]),
	// The registry's validation decides which numbers a rule may carry, and says why.
	limit: v.optional(v.nullable(v.number())),
	conditions: pipe(array(toolRuleConditionInput), maxLength(8)),
	message: pipe(string(), minLength(1), maxLength(500)),
});

export const toolRuleListInput = object({ slug: workspaceSlug });
export const toolRuleCreateInput = object({ slug: workspaceSlug, rule: toolRuleInput });
export const toolRuleEditInput = object({ slug: workspaceSlug, id: rowId, rule: toolRuleInput });

export const listToolRules = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(toolRuleListInput))
	.handler(async ({ data }) => {
		const { registry } = await managedOf(data.slug);
		return await registry.listToolRuleStates();
	});

export const createToolRule = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(toolRuleCreateInput))
	.handler(async ({ data }) => {
		const { registry, userId } = await managedOf(data.slug);
		return await registry.createToolRule(data.rule, userId);
	});

export const editToolRule = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(toolRuleEditInput))
	.handler(async ({ data }) => {
		const { registry, userId } = await managedOf(data.slug);
		await registry.editToolRule(data.id, data.rule, userId);
	});

export const deleteToolRule = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("id")))
	.handler(async ({ data }) => {
		const { registry, userId } = await managedOf(data.slug);
		await registry.deleteToolRule(data.id, userId);
	});
