import { AGENTS_STAGING } from "@gateweave/agents-registry";
import { isAdmin } from "#/lib/roles";
import { currentMember } from "./access";
import { registryFor } from "./registry";

function notFound(): Response {
	return Response.json({ error: "Not found" }, { status: 404 });
}

/**
 * The two-lane Devin watchdog's staging readback, for workspace owners and admins only. The
 * registry answers with lane aliases and scheduling state alone; provider ids, messages,
 * credentials and cursors never cross this route.
 */
export async function devinWatchdogReadback(
	request: Request,
	workspaceSlug: string,
): Promise<Response> {
	if (new URL(request.url).origin !== AGENTS_STAGING) return notFound();
	const member = await currentMember(workspaceSlug);
	if (!member || !isAdmin(member.membership.role)) return notFound();
	const lanes = await registryFor(member.membership).devinWatchdogReadback();
	if (!lanes) return notFound();
	return Response.json({ lanes }, { headers: { "cache-control": "no-store" } });
}
