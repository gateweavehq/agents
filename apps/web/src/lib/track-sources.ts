import { trackSourceOrigin } from "@gateweave/agents-model";
import { object, uuid } from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import { workspaceSlug, zodShapedValidator } from "#/lib/validator";

export const trackSourceListInput = object({ slug: workspaceSlug });
const workspace = trackSourceListInput;

async function sourceAdmin(slug: string) {
	const { currentMember } = await import("#/server/access");
	const { isAdmin } = await import("#/lib/roles");
	const member = await currentMember(slug);
	if (!member) throw new Error("Workspace not found");
	if (!isAdmin(member.membership.role)) throw new Error("Only admins can do this");
	return member;
}

export const trackSourceBeginInput = object({ slug: workspaceSlug, trackUrl: trackSourceOrigin });

export const beginTrackSource = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(trackSourceBeginInput))
	.handler(async ({ data }) => {
		const { demoEnabled, OFF_IN_DEMO } = await import("#/server/demo/mode");
		if (demoEnabled()) throw new Error(OFF_IN_DEMO);
		const member = await sourceAdmin(data.slug);
		const { registryFor } = await import("#/server/registry");
		const { appOrigin } = await import("#/server/origin");
		const { beginSourceConnect } = await import("#/server/track-connect");
		return beginSourceConnect(
			registryFor(member.membership),
			member.user.id,
			member.membership.workspaceId,
			data.trackUrl,
			appOrigin(),
		);
	});

export const getTrackSources = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspace))
	.handler(async ({ data }) => {
		const member = await sourceAdmin(data.slug);
		const { demoEnabled } = await import("#/server/demo/mode");
		if (demoEnabled()) return [];
		const { registryFor } = await import("#/server/registry");
		return registryFor(member.membership).listTrackSources();
	});

export const trackSourceDisconnectInput = object({ slug: workspaceSlug, connectionId: uuid() });

export const disconnectTrackSource = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(trackSourceDisconnectInput))
	.handler(async ({ data }) => {
		const { demoEnabled, OFF_IN_DEMO } = await import("#/server/demo/mode");
		if (demoEnabled()) throw new Error(OFF_IN_DEMO);
		const member = await sourceAdmin(data.slug);
		const { registryFor } = await import("#/server/registry");
		return registryFor(member.membership).removeTrackSource(data.connectionId);
	});
