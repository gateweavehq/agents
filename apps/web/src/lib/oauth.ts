import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { z } from "zod";

/** CIMD ids are URLs, not opaque generated ids; keep long metadata paths usable but bounded. */
const CLIENT_ID_MAX_LENGTH = 2048;
const clientIdInput = z.string().min(1).max(CLIENT_ID_MAX_LENGTH);

/** The host a URL client identifies itself with, when it is one. */
export function clientHost(clientId: string): string | null {
	const identifier = URL.parse(clientId);
	return identifier?.protocol === "https:" ? identifier.host : null;
}

export interface ConsentRequest {
	/** The app asking for access, as it named itself when it registered. */
	clientName: string;
	clientHost: string | null;
	viewer: { email: string } | null;
	/** The workspace chosen for an external read-only grant, when this flow has one. */
	workspaceName: string | null;
	/** The exact resource URI of the external read-only façade, where served. */
	externalResource: string | null;
}

/** What the consent page shows. Null when the client does not exist or was disabled. */
export const getConsentRequest = createServerFn({ method: "GET" })
	.validator(
		z.object({
			clientId: clientIdInput,
			oauthQuery: z.string().min(1).max(16_384).nullable(),
		}),
	)
	.handler(async ({ data: { clientId, oauthQuery } }): Promise<ConsentRequest | null> => {
		const { externalMcpResource, externalWorkspaceIdOf, getAuth } = await import("#/server/auth");
		const auth = getAuth();
		const headers = getRequestHeaders();
		const session = await auth.api.getSession({ headers });
		if (!session) {
			return {
				clientName: "",
				clientHost: null,
				viewer: null,
				workspaceName: null,
				externalResource: null,
			};
		}
		try {
			const client = await auth.api.getOAuthClientPublic({
				query: { client_id: clientId },
				headers,
			});
			const workspaceId = oauthQuery ? await externalWorkspaceIdOf(oauthQuery) : null;
			let workspaceName: string | null = null;
			if (workspaceId) {
				const { db } = await import("#/server/auth");
				const { schema } = await import("#/server/db");
				const { and, eq } = await import("drizzle-orm");
				const workspace = await db
					.select({ name: schema.organization.name })
					.from(schema.organization)
					.innerJoin(
						schema.member,
						and(
							eq(schema.member.organizationId, schema.organization.id),
							eq(schema.member.userId, session.user.id),
						),
					)
					.where(eq(schema.organization.id, workspaceId))
					.get();
				workspaceName = workspace?.name ?? null;
			}
			return {
				clientName: client.client_name?.trim() || "An unnamed app",
				clientHost: clientHost(client.client_id),
				viewer: { email: session.user.email },
				workspaceName,
				externalResource: externalMcpResource ?? null,
			};
		} catch {
			return null;
		}
	});

/** Where a grant goes, in terms a person can check. Shared by the consent page and the account page. */
export function destination(redirectUri: string | null | undefined): string {
	if (!redirectUri) return "the app";
	try {
		const url = new URL(redirectUri);
		if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
			return "an app on this computer";
		}
		return url.protocol === "https:" || url.protocol === "http:" ? url.host : url.protocol;
	} catch {
		return "the app";
	}
}

/** Every registered destination, so one registered first cannot hide the rest. */
export function destinations(redirectUris: string[]): string {
	const places = [...new Set(redirectUris.map((uri) => destination(uri)))];
	if (places.length === 0) return "the app";
	if (places.length === 1) return places[0] ?? "the app";
	return `${places.slice(0, -1).join(", ")} or ${places.at(-1)}`;
}

export interface AssistantGrant {
	clientId: string;
	/** The host a URL client identifies itself with, or null for an opaque registered id. */
	clientHost: string | null;
	/** What the app called itself, or null if it gave no name. */
	name: string | null;
	goesTo: string;
	operatorAccess: boolean;
	taskAccess: boolean;
	externalWorkspaces: ({ name: string; slug: string } | null)[];
	allowedAt: number;
	lastUsedAt: number | null;
}

/** The signed-in person's grants to AI assistants, most recently used first. */
export const getAssistantGrants = createServerFn({ method: "GET" }).handler(
	async (): Promise<AssistantGrant[]> => {
		const { db, getAuth } = await import("#/server/auth");
		const { listGrants } = await import("#/server/auth/grants");
		const session = await getAuth().api.getSession({ headers: getRequestHeaders() });
		if (!session) return [];
		const grants = await listGrants(db, session.user.id);
		return grants.map(
			({
				clientId,
				name,
				redirectUris,
				operatorAccess,
				taskAccess,
				externalWorkspaces,
				allowedAt,
				lastUsedAt,
			}) => ({
				clientId,
				clientHost: clientHost(clientId),
				name,
				goesTo: destinations(redirectUris),
				operatorAccess,
				taskAccess,
				externalWorkspaces,
				allowedAt,
				lastUsedAt,
			}),
		);
	},
);

export type TakeBackAssistantResult = {
	status: "signed-out" | "taken-back" | "already-gone";
};

/**
 * Ends the signed-in person's grant to one app at once. An expired session is distinct: the app
 * must not call that a successful take-back, because nothing was removed.
 */
export const takeBackAssistant = createServerFn({ method: "POST" })
	.validator(clientIdInput)
	.handler(async ({ data: clientId }): Promise<TakeBackAssistantResult> => {
		const { db, getAuth } = await import("#/server/auth");
		const { takeBack } = await import("#/server/auth/grants");
		const session = await getAuth().api.getSession({ headers: getRequestHeaders() });
		if (!session) return { status: "signed-out" };
		return {
			status: (await takeBack(db, session.user.id, clientId)) ? "taken-back" : "already-gone",
		};
	});
