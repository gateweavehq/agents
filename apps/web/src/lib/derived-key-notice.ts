import { createServerFn } from "@tanstack/react-start";
import { workspaceSlug, zodShapedValidator } from "#/lib/validator";

/** Only the Models settings loader calls this; the shared provider-key read stays cheap. */
export const hasDerivedValuesForModels = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<boolean> => {
		const { currentMember } = await import("#/server/access");
		const { isAdmin } = await import("#/lib/roles");
		const member = await currentMember(slug);
		if (!member || !isAdmin(member.membership.role)) return false;
		const { registryFor } = await import("#/server/registry");
		return (await registryFor(member.membership).sealedCounts()).derived > 0;
	});
