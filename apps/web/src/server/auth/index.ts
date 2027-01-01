import { env, waitUntil } from "cloudflare:workers";
import { forgetDepartedMember } from "../code-readers";
import { createDb } from "../db";
import { demoEnabled } from "../demo/mode";
import { mailer } from "../email";
import { forgetInWorkspaces } from "../erasure";
import {
	allowInvitationEmail,
	allowPasswordTry,
	allowSpentTriesEmail,
	authRateLimits,
} from "../rate-limit";
import { countedByWhoSentIt } from "../workers-address";
import { finishWorkspaceDeletion } from "../workspace-deletion";
import { placeNewWorkspace } from "../workspaces";
import { createAuth } from "./config";
import { signedExternalWorkspaceName } from "./external-consent";
import { boundedRegistration } from "./registration-size";

export const db = createDb(env.DB);

const baseURL = env.BETTER_AUTH_URL || undefined;

/**
 * The MCP endpoint's canonical URL. Agents' tokens are bound to it, so it exists only when the
 * base URL is pinned rather than inferred from each request.
 */
export const mcpResource = baseURL ? new URL("/mcp", baseURL).href : undefined;

/** The read-only external façade's canonical URL. Staging-only until the client matrix passes. */
export const externalMcpResource =
	baseURL && env.EXTERNAL_MCP === "1" ? new URL("/mcp/external", baseURL).href : undefined;

/** On the public demo, visitors get in only through "Open the demo" (`../demo/start.ts`). */
const demo = demoEnabled();

const oidc =
	!demo && env.OIDC_ISSUER && env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET
		? {
				issuer: env.OIDC_ISSUER,
				clientId: env.OIDC_CLIENT_ID,
				clientSecret: env.OIDC_CLIENT_SECRET,
			}
		: undefined;

const githubSignIn =
	!demo && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
		? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
		: undefined;

let kept: ReturnType<typeof buildAuth> | undefined;

/**
 * The Better Auth instance this isolate keeps, built on first use and kept once its setup has
 * finished. Better Auth starts resolving its context as soon as it is created, and the oauth-provider
 * plugin queries D1 while doing so (it seeds `oauth_resource`). workerd forbids I/O in global scope,
 * so building at module load logs an error on every cold start. It also settles a promise only in the
 * request that made it: kept any earlier, an instance whose request was cancelled during its setup
 * would fail every later one. Until one is ready, each caller gets its own.
 */
export function getAuth() {
	if (kept) return kept;
	const made = buildAuth();
	made.$context.then(
		() => {
			kept ??= made;
		},
		// Whoever uses it is told why its setup failed. The next caller tries again.
		() => {},
	);
	return made;
}

/** The workspace named by a signed external authorization query, or null when invalid. */
export async function externalWorkspaceNameOf(
	oauthQuery: string,
	userId: string,
): Promise<string | null> {
	if (!externalMcpResource) return null;
	try {
		return await signedExternalWorkspaceName(db, env.BETTER_AUTH_SECRET, userId, oauthQuery);
	} catch {
		return null;
	}
}

/**
 * Everything from outside reaches Better Auth through here, because its handler counts a request
 * first of all, before anything in it can step in.
 */
export async function handleAuthRequest(request: Request): Promise<Response> {
	return getAuth().handler(await countedByWhoSentIt(request));
}

const PROVIDER_LOGOUT = "/api/auth/backchannel-logout/";

/**
 * Takes a POST for Better Auth. A provider waits only so long for the answer to a logout token, and
 * its giving up would cancel the request, leaving someone signed in to Agents after signing out there.
 * So a logout is seen through once it has arrived, and read first, while the sender is still there.
 */
export async function postToAuth(request: Request): Promise<Response> {
	if (!new URL(request.url).pathname.startsWith(PROVIDER_LOGOUT)) {
		const bounded = await boundedRegistration(request);
		return bounded instanceof Response ? bounded : handleAuthRequest(bounded);
	}
	const arrived = new Request(request.url, {
		method: "POST",
		headers: request.headers,
		body: await request.arrayBuffer(),
	});
	const answer = handleAuthRequest(arrived);
	waitUntil(answer);
	return answer;
}

function buildAuth() {
	return createAuth({
		db,
		secret: env.BETTER_AUTH_SECRET,
		baseURL,
		// A deployed Worker answers over HTTPS. Local dev has no certificate.
		secureCookies: !baseURL && !import.meta.env.DEV,
		mcpResource,
		externalMcpResource,
		...(mcpResource && env.OAUTH_CIMD === "1" ? { cimd: {} } : {}),
		github: githubSignIn,
		oidc,
		mailer,
		runInBackground: waitUntil,
		rateLimitStorage: authRateLimits,
		allowPasswordTry,
		allowSpentTriesEmail,
		allowInvitationEmail,
		// A new workspace's objects go where the deployment keeps workspaces. If noting that fails,
		// they are made outside any jurisdiction, and the daily run moves them.
		onWorkspaceCreated: (workspaceId) =>
			logFailure(placeNewWorkspace(db, workspaceId), "placing a new workspace"),
		// The conversations and the registry are deleted with their workspace. One that fails keeps
		// its note, and the daily run tries again; until then nothing of it is reachable, since only
		// members get through and none are left.
		onWorkspaceDeleted: (workspaceId) =>
			logFailure(finishWorkspaceDeletion(db, workspaceId), "workspace deletion"),
		// A workspace that does not answer is asked again by the daily cron.
		onAccountDeleted: (userId) =>
			logFailure(forgetInWorkspaces(db, userId), "forgetting a deleted account"),
		// A registry that does not answer keeps the grant, which reads still refuse, since each one
		// checks the membership row first; the repository page forgets it when it next lists readers.
		onMemberGone: (workspaceId, memberId) =>
			logFailure(
				forgetDepartedMember(db, workspaceId, memberId),
				"forgetting a departed member's code grants",
			),
		demo,
	});
}

async function logFailure(work: Promise<unknown>, what: string) {
	try {
		await work;
	} catch (error) {
		console.error(`auth: ${what} failed`, error);
	}
}

export const githubEnabled = Boolean(githubSignIn);

export const emailEnabled = Boolean(mailer);

/** What the sign-in page calls the OpenID Connect provider, if there is one. */
export const oidcProviderName = oidc ? env.OIDC_PROVIDER_NAME || "single sign-on" : null;
