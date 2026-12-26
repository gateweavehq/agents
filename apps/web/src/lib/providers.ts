/**
 * The workspace's model provider keys. Members see which providers have a key; owners and admins
 * add, check and remove them. A key goes to the registry and never comes back: the pages get its
 * last four characters.
 */
import {
	KEYED_PROVIDERS,
	type ModelKeyCaps,
	modelKeyCapsInput,
	type ProviderKey,
	type ProviderModel,
	providerKeyInput,
	type SandboxOffer,
	sandboxIdleMinutes,
	sandboxLimits,
	sandboxOfferTo,
	type WorkersAiOffer,
	workersAiDailyLimit,
} from "@gateweave/agents-model";
import { object, picklist } from "@gateweave/agents-model/schema";
import type { SecretsProblem } from "@gateweave/agents-registry";
import { createServerFn } from "@tanstack/react-start";
import { invitationLink } from "#/lib/invitation";
import { workspaceSlug, zodShapedValidator } from "#/lib/validator";

// Workers AI has no key to check or remove.
const provider = picklist(KEYED_PROVIDERS);

export const providerKeySaveInput = object({ slug: workspaceSlug, key: providerKeyInput });
export const modelKeyCapsSaveInput = object({ slug: workspaceSlug, caps: modelKeyCapsInput });
/** Checking a provider's key or removing it. */
export const providerKeyTargetInput = object({ slug: workspaceSlug, provider });

async function memberOf(slug: string, admin: boolean) {
	const { currentMember } = await import("#/server/access");
	const { isAdmin } = await import("#/lib/roles");
	const member = await currentMember(slug);
	if (!member) return null;
	if (admin && !isAdmin(member.membership.role)) throw new Error("Only admins can do this");
	const [{ registryFor }, { auditFor }] = await Promise.all([
		import("#/server/registry"),
		import("#/server/audit"),
	]);
	return { member, registry: registryFor(member.membership), audit: auditFor(member) };
}

/** The workspace's sandbox time and limits for the day and month (UTC). */
export interface SandboxTime {
	minutes: number;
	limit: number | null;
	monthMinutes: number;
	monthLimit: number | null;
	monthResetsOn: string;
}

/** What the workspace spent on Workers AI today (UTC), in US dollars, and the server's daily limit. */
export interface WorkersAiSpend {
	dollars: number;
	limit: number | null;
}

/**
 * The keys, why the workspace cannot keep keys on this server if it cannot (the registry's
 * `secretsState`: the server has no key to seal with, or lost the one that sealed what the
 * workspace holds), whether it offers
 * Workers AI, which has no key: the deployment pays for it, and whether it runs sandboxes for the
 * workspace, which the deployment pays for too, with the workspace's usage today and this month.
 */
export const getProviderKeys = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(
		async ({
			data: slug,
		}): Promise<{
			configured: boolean;
			problem: SecretsProblem | null;
			keys: ProviderKey[];
			caps: ModelKeyCaps;
			/** Whether this workspace may use Workers AI now. */
			workersAi: boolean;
			workersAiOffer: WorkersAiOffer;
			workersAiSpend: WorkersAiSpend | null;
			/**
			 * Where to ask for an invitation to what the server offers by invitation: a link, or
			 * null when it names nowhere (`INVITATION_CONTACT`).
			 */
			invitation: string | null;
			sandbox: SandboxOffer;
			/** Minutes without use after which a sandbox stops, as the server sets it. */
			sandboxIdleMinutes: number;
			sandboxTime: SandboxTime | null;
		} | null> => {
			const found = await memberOf(slug, false);
			if (!found) return null;
			const { env } = await import("cloudflare:workers");
			const { sandboxMonthResetsOn, utcMonth } = await import("@gateweave/agents-registry");
			const { workersAiOffer } = await import("#/server/workers-ai");
			const { workspaceId } = found.member.membership;
			const sandbox = sandboxOfferTo(env, workspaceId);
			const offer = workersAiOffer(workspaceId);
			const [problem, keys, caps, seconds, monthSeconds, dollars] = await Promise.all([
				found.registry.secretsState(),
				found.registry.listProviderKeys(),
				found.registry.getModelKeyCaps(),
				sandbox === "offered" ? found.registry.sandboxSecondsToday() : null,
				sandbox === "offered" ? found.registry.sandboxSecondsThisMonth() : null,
				offer === "offered" ? found.registry.workersAiSpentToday() : null,
			]);
			const { dailyMinutes, monthlyMinutes } = sandboxLimits(env);
			return {
				configured: problem === null,
				problem,
				keys,
				caps,
				workersAi: offer === "offered",
				workersAiOffer: offer,
				workersAiSpend: dollars === null ? null : { dollars, limit: workersAiDailyLimit(env) },
				invitation: invitationLink(env.INVITATION_CONTACT, {
					id: workspaceId,
					name: found.member.membership.workspaceName,
				}),
				sandbox,
				sandboxIdleMinutes: sandboxIdleMinutes(env),
				sandboxTime:
					seconds === null || monthSeconds === null
						? null
						: {
								minutes: Math.ceil(seconds / 60),
								limit: dailyMinutes,
								monthMinutes: monthSeconds / 60,
								monthLimit: monthlyMinutes,
								monthResetsOn: sandboxMonthResetsOn(utcMonth(Date.now())),
							},
			};
		},
	);

/**
 * The models Workers AI offers this server, for any member to see in Settings: null when the
 * server does not offer it, and the reason in the app's words when Cloudflare would not say.
 */
export const getWorkersAiModels = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<ProviderModel[] | string | null> => {
		const found = await memberOf(slug, false);
		if (!found) return null;
		const { offersWorkersAi, workersAiModels } = await import("#/server/workers-ai");
		if (!offersWorkersAi(found.member.membership.workspaceId)) return null;
		return workersAiModels().catch((failure: unknown) =>
			failure instanceof Error ? failure.message : "Something went wrong",
		);
	});

export const saveProviderKey = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(providerKeySaveInput))
	.handler(async ({ data }): Promise<ProviderKey> => {
		const found = await memberOf(data.slug, true);
		if (!found) throw new Error("Workspace not found");
		const { name, email } = found.member.user;
		const saved = await found.registry.saveProviderKey(data.key, name || email);
		if ("status" in saved) throw new Error(saved.message);
		const { provider } = data.key;
		await found.audit({
			action: "providerKey.saved",
			target: { type: "providerKey", id: provider, label: provider },
		});
		return saved;
	});

/** Saves the model-key spending caps. A fresh session is required, as for other sensitive settings. */
export const saveModelKeyCaps = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(modelKeyCapsSaveInput))
	.handler(async ({ data }): Promise<boolean> => {
		const found = await memberOf(data.slug, true);
		if (!found) throw new Error("Workspace not found");
		const { requireFreshSession } = await import("#/server/access");
		await requireFreshSession(found.member.sessionCreatedAt, "change these spending caps");
		await found.registry.setModelKeyCaps(data.caps);
		await found.audit({
			action: "modelKeyCaps.saved",
			target: { type: "modelKeyCaps", id: "workspace", label: "model keys" },
		});
		return true;
	});

/** Tries the key by listing the provider's models, which costs nothing. */
export const checkProviderKey = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(providerKeyTargetInput))
	.handler(async ({ data }): Promise<ProviderKey> => {
		const found = await memberOf(data.slug, true);
		if (!found) throw new Error("Workspace not found");
		const checked = await found.registry.checkProviderKey(data.provider);
		if ("status" in checked) throw new Error(checked.message);
		return checked;
	});

export const removeProviderKey = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(providerKeyTargetInput))
	.handler(async ({ data }): Promise<boolean> => {
		const found = await memberOf(data.slug, true);
		if (!found) throw new Error("Workspace not found");
		const removed = await found.registry.removeProviderKey(data.provider);
		if (removed) {
			await found.audit({
				action: "providerKey.removed",
				target: { type: "providerKey", id: data.provider, label: data.provider },
			});
		}
		return removed;
	});
