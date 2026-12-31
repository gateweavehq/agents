import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { UNREACHABLE } from "./unreachable";

/**
 * A request that gets no answer comes back as an `error`, like a refusal. Better Auth would reject
 * instead, and a form that only reads `error` would stay disabled and say nothing. A request that
 * was called off still rejects.
 */
async function answered(input: Parameters<typeof fetch>[0], init?: RequestInit) {
	try {
		return await fetch(input, init);
	} catch (error) {
		if (init?.signal?.aborted) throw error;
		return Response.json({ message: UNREACHABLE }, { status: 503 });
	}
}

export const authClient = createAuthClient({
	fetchOptions: { customFetchImpl: answered },
	// oauthProviderClient carries an agent's pending authorization through sign-in and consent.
	plugins: [organizationClient(), oauthProviderClient()],
});

/**
 * Whether this page is a step of an agent's authorization (an MCP client signing in). Such pages
 * carry the signed authorization request in their query, and Better Auth decides where to go next.
 */
export function inAuthorizationFlow(search: string): boolean {
	return new URLSearchParams(search).has("sig");
}
