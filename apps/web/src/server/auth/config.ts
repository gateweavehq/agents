import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { email as emailAddress, object, string } from "@gateweave/agents-model/schema";
import type { BetterAuthRateLimitOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { jwt, organization } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import * as v from "valibot";
import { invitationLink } from "../../lib/invitation-link";
import { slugProblem } from "../../lib/slug";
import { recordAudit } from "../audit";
import type { Database } from "../db";
import { schema } from "../db";
import type { Mailer } from "../email/mailer";
import { invitationEmail, passwordResetEmail, verificationEmail } from "../email/templates";
import { tellOfChangedPassword, validName, validRename } from "./account-changes";
import { type AuditedPath, auditRecordOf, isAuditedPath, type Replaced } from "./audit";
import { fetchClientMetadataResource } from "./cimd-transport";
import { CONFIRM_ADDRESS, confirmAddress, confirmationLink, READ_LINK } from "./confirm-address";
import { DELETE_ACCOUNT, deleteAccount } from "./delete-account";
import {
	deploymentPlugin,
	grantProviderPass,
	mayMakeAccount,
	SIGN_UP_CLOSED,
	spendPass,
} from "./deployment";
import { databaseAdapter } from "./duplicates";
import { externalWorkspaceConsent } from "./external-consent";
import { stringsOf } from "./grants";
import {
	canInvite,
	endInvitationsOf,
	endUncountedInvitations,
	INVITER_GONE,
	INVITER_NOT_OWNER,
	mayStillInvite,
} from "./invitations";
import {
	type OidcProvider,
	oidcDatabaseHooks,
	oidcSignIn,
	signsInThroughProvider,
} from "./oidc-sign-in";
import { passwordTries, tellOfSpentTries } from "./password-tries";
import { passwordResetLink } from "./reset-link";
import { endOtherWaysIn } from "./reset-unconfirmed";
import { EXTERNAL_MCP_SCOPE, MCP_CODE_SCOPE, MCP_RUN_SCOPE, MCP_SCOPE } from "./scopes";
import { sessionOf } from "./session-of";

export interface AuthConfig {
	db: Database;
	secret: string;
	baseURL?: string | undefined;
	/**
	 * Marks cookies `Secure` whatever the base URL says. Without a pinned `baseURL`, Better Auth
	 * decides from NODE_ENV, which a Worker never has, and leaves the attribute off.
	 */
	secureCookies?: boolean | undefined;
	github?: { clientId: string; clientSecret: string } | undefined;
	/** An OpenID Connect provider to offer on the sign-in page. */
	oidc?: OidcProvider | undefined;
	/**
	 * URL of the MCP endpoint. Turns Agents into an OAuth server that AI agents sign in to, with
	 * tokens bound to this URL. It must be canonical, so it needs a pinned `baseURL`.
	 */
	mcpResource?: string | undefined;
	/** URL of the read-only external MCP façade, when this deployment enables it. */
	externalMcpResource?: string | undefined;
	/** Enables Client ID Metadata Documents beside dynamic registration. Tests may pin the transport. */
	cimd?:
		| { enabled?: boolean | undefined; fetchClientMetadataResource?: ClientMetadataResourceFetch }
		| undefined;
	/** Sends email. Without it, password reset is off and invitations are links to share. */
	mailer?: Mailer | undefined;
	/** Keeps work such as sending email going after the response, like `ctx.waitUntil`. */
	runInBackground?: ((work: Promise<unknown>) => void) | undefined;
	/** Where rate limits are counted. This isolate's memory without it. */
	rateLimitStorage?: BetterAuthRateLimitOptions["customStorage"];
	/** Whether someone signed in as this person may offer another password. Unlimited without it. */
	allowPasswordTry?: ((userId: string) => Promise<boolean>) | undefined;
	/** Whether this person may be emailed about those tries running out. Never without it. */
	allowSpentTriesEmail?: ((userId: string) => Promise<boolean>) | undefined;
	/**
	 * Whether this person may send one more invitation by email, counting it if so: at most
	 * `INVITATION_EMAILS_PER_DAY`, kept outside the invitation rows, which a resend and a deleted
	 * workspace do not add to.
	 */
	allowInvitationEmail?: ((userId: string, accountMadeAt?: Date) => Promise<boolean>) | undefined;
	/** Called after a workspace is made, to note where its Durable Objects go. */
	onWorkspaceCreated?: ((workspaceId: string) => Promise<void>) | undefined;
	/** Called after a workspace is deleted, to delete what it held outside D1. */
	onWorkspaceDeleted?: ((workspaceId: string) => Promise<void>) | undefined;
	/** Called after an account is deleted, to have its workspaces forget the person. */
	onAccountDeleted?: ((userId: string) => Promise<void>) | undefined;
	/**
	 * Called after a member is removed or leaves, with the membership row that is gone, so their
	 * workspace forgets what was granted to that row (code readers, AGT-324). Awaited; it should
	 * not throw.
	 */
	onMemberGone?: ((workspaceId: string, memberId: string) => Promise<void>) | undefined;
	/**
	 * The public demo: visitors get in only through "Open the demo", which makes their account on
	 * the server, so every other way in and every change to an account is refused.
	 */
	demo?: boolean | undefined;
}

/**
 * Builds the Better Auth instance. Kept free of `cloudflare:workers` imports so the Better Auth
 * CLI can load it to generate the database schema.
 *
 * Workspaces are Better Auth organizations: the plugin owns members, roles and invitations.
 */
export function createAuth(config: AuthConfig) {
	const { mailer } = config;
	const oidcHooks = oidcDatabaseHooks(config.db);
	// What an audited change replaced, read before it is made, for the after hook to record.
	const replacedBy = new WeakMap<Request, Replaced>();
	// The public demo reads no code (AGT-324): it neither offers, registers nor issues the scope.
	const codeScopes = config.demo ? [] : [MCP_CODE_SCOPE];
	const operatorDefaults = [
		"openid",
		"profile",
		"email",
		"offline_access",
		MCP_SCOPE,
		MCP_RUN_SCOPE,
	];

	/** Records what an audited path did. Logged, not thrown, when it fails: the change is made. */
	async function audit(
		path: AuditedPath,
		actorId: string,
		answer: unknown,
		body: unknown,
		request?: Request,
	) {
		const made = auditRecordOf(path, answer, {
			body,
			replaced: request && replacedBy.get(request),
		});
		if (!made) return;
		try {
			await recordAudit(config.db, made.workspaceId, actorId, made.record);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			console.error(`audit: could not record ${made.record.action}: ${reason}`);
		}
	}

	return betterAuth({
		secret: config.secret,
		baseURL: config.baseURL,
		database: databaseAdapter(config.db),
		telemetry: { enabled: false },
		verification: {
			storeIdentifier: {
				default: "plain",
				overrides: { "reset-password:": "hashed" },
			},
		},
		// Better Auth only turns its limiter on by itself when NODE_ENV is "production", which a
		// Worker never sets. Its built-in rules allow 3 sign-ins per 10 seconds per client. It
		// stays on in local dev too, so what works there works deployed.
		rateLimit: {
			enabled: true,
			...DEFAULT_AUTH_LIMIT,
			customRules: {
				// Each invitation can send an email, so admins get fewer than the default 100 per 10s.
				"/organization/invite-member": { window: 60, max: 20 },
				// Nobody needs more than a few new workspaces a minute.
				"/organization/create": { window: 60, max: 10 },
				// Someone holding a stolen cookie would otherwise have a way to guess at the password.
				"/change-password": { window: 60, max: 5 },
				// Nobody needs to change their name more than a few times a minute.
				"/update-user": { window: 60, max: 10 },
			},
			...(config.rateLimitStorage && { customStorage: config.rateLimitStorage }),
		},
		advanced: {
			// Each query is a trip to the database's one primary from wherever the Worker runs, about
			// 240 ms from Tokyo. This reads a session and its person in one.
			database: { joins: true },
			ipAddress: {
				// Cloudflare sets this to the address it saw. Clients can add to X-Forwarded-For,
				// and Better Auth puts every request whose address it cannot trust in one bucket.
				ipAddressHeaders: ["cf-connecting-ip"],
			},
			// Only the attribute: `useSecureCookies` would also rename the cookies to `__Secure-...`,
			// which signs everyone out.
			...(config.secureCookies && { defaultCookieAttributes: { secure: true } }),
			// Email goes out after the response. For password reset this also keeps the response
			// time the same whether or not the account exists.
			...(config.runInBackground && {
				backgroundTasks: { handler: config.runInBackground },
			}),
		},
		emailAndPassword: {
			enabled: true,
			// A reset is how someone takes an account back, so it ends every other session. That includes
			// the kind `docs/self-hosting.md` says to make by hand on a server with no email.
			revokeSessionsOnPasswordReset: true,
			...(mailer && {
				sendResetPassword: async ({ user, url }) => {
					await mailer.send({
						to: user.email,
						...passwordResetEmail({ url: passwordResetLink(url) }),
						reset: true,
					});
				},
				// Without email no address is ever confirmed, so there this would say nothing.
				onPasswordReset: async ({ user }) => {
					if (!user.emailVerified) await endOtherWaysIn(config.db, user.id);
				},
			}),
		},
		socialProviders: config.github ? { github: config.github } : {},
		session: {
			additionalFields: {
				/** The provider's session this one came from, which its logout tokens name. */
				oidcSid: { type: "string", required: false, input: false, returned: false, index: true },
			},
		},
		databaseHooks: {
			user: {
				create: {
					// Every way an account is made comes through here, so this is where a closed server
					// refuses, and the trigger `user_needs_a_way_in` holds it if something skips this.
					before: async (user, context) => {
						const viaProvider = signsInThroughProvider(context);
						if (!(await mayMakeAccount(config.db, user.email, { viaProvider }))) {
							throw APIError.from("FORBIDDEN", SIGN_UP_CLOSED);
						}
						// The trigger cannot tell where an account comes from, so with trust on it wants this.
						if (viaProvider) await grantProviderPass(config.db, user.email);
						// A picture is fetched by the browser of everyone in someone's workspaces, so whoever
						// chooses its address learns who is looking and from where. The form sends none.
						return context?.path === "/sign-up/email" ? { data: { image: null } } : undefined;
					},
					after: async (user) => spendPass(config.db, user.email),
				},
			},
			account: oidcHooks.account,
			session: { create: oidcHooks.session.create, delete: oidcHooks.session.delete },
		},
		disabledPaths: [
			// Returns every pending invitation to any member, ids included (see the hook below).
			// The app does not use it.
			"/organization/get-full-organization",
			// The JWT plugin's session-to-token exchange. Agents get tokens through OAuth instead.
			"/token",
			// The rest are offered to any session, and the app does not use them. A cookie may be stolen.
			// Takes a password away on a recent session alone, and deleting an account then asks for
			// none. Gateweave ID keeps it, and asks for the password there; see its passwordRemoval.
			"/unlink-account",
			// Say whether a password is right, faster than deleting an account lets anyone guess.
			"/verify-password",
			// An account keeps none of a provider's tokens, so these have nothing to give.
			"/get-access-token",
			"/refresh-token",
			"/account-info",
			"/list-accounts",
			// Hands over the tokens of someone's sessions.
			"/list-sessions",
			// Adds another way into the account, on a session alone. No page offers it, and signing in
			// links an account by itself where that is safe.
			"/link-social",
			// Agents register themselves, and no page manages what they registered or were granted.
			"/oauth2/create-client",
			"/oauth2/get-client",
			"/oauth2/get-clients",
			"/oauth2/update-client",
			"/oauth2/delete-client",
			"/oauth2/client/rotate-keys",
			"/oauth2/client/rotate-secret",
			"/oauth2/get-consent",
			"/oauth2/get-consents",
			"/oauth2/update-consent",
			"/oauth2/delete-consent",
		],
		emailVerification: mailer && {
			sendVerificationEmail: async ({ user, url }) => {
				await mailer.send({
					to: user.email,
					...verificationEmail({ url: confirmationLink(url) }),
				});
			},
			sendOnSignUp: true,
			expiresIn: VERIFICATION_LIFETIME_SECONDS,
		},
		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				// `ctx.request` is set for HTTP requests and absent for direct `auth.api` calls, which is
				// how the demo makes its visitors' accounts.
				if (config.demo && ctx.request && isDemoBlocked(ctx.path)) {
					throw new APIError("FORBIDDEN", { message: "Not available in the demo" });
				}
				if (ctx.request) {
					const replaced = await replacedFor(config.db, ctx.path, ctx.body);
					if (replaced) replacedBy.set(ctx.request, replaced);
				}
				// Better Auth defaults a missing scope to the client's full registration, which
				// includes code. Match the provider's source for each method before it signs the query.
				if (ctx.path === "/oauth2/authorize") {
					// When consent or workspace selection resumes authorization, the provider
					// passes its verified query and the original POST body belongs to that other route.
					const form = ctx.method === "POST" && !("authorizeSettings" in ctx);
					const field = form ? "body" : "query";
					const params = ctx[field];
					if (params?.scope === undefined) {
						// With two resources there is no shared default. The caller must choose one.
						if (config.externalMcpResource) throw mixedAccessError();
						return { context: { [field]: { ...params, scope: operatorDefaults.join(" ") } } };
					}
				}
				if (ctx.path === "/oauth2/token" && ctx.body?.grant_type === "refresh_token") {
					// A refresh must not outlive the consent it rests on: scopes a re-approval
					// dropped leave the renewed access token, and without offline_access the
					// refresh token itself is over.
					const presented: unknown = ctx.body?.refresh_token;
					if (typeof presented === "string" && presented !== "") {
						// The lookup must hash what the client presents the way the provider stored
						// it: the default storeTokens "hashed" (SHA-256, base64url without padding),
						// with no prefix.refreshToken to strip and no formatRefreshToken encryption.
						const digest = await crypto.subtle.digest(
							"SHA-256",
							new TextEncoder().encode(presented),
						);
						const binary = Array.from(new Uint8Array(digest), (byte) =>
							String.fromCharCode(byte),
						).join("");
						const hashed = btoa(binary)
							.replaceAll("+", "-")
							.replaceAll("/", "_")
							.replace(/=+$/, "");
						const stored = await config.db
							.select({
								scopes: schema.oauthRefreshToken.scopes,
								userId: schema.oauthRefreshToken.userId,
								clientId: schema.oauthRefreshToken.clientId,
								referenceId: schema.oauthRefreshToken.referenceId,
								consentId: schema.oauthRefreshToken.consentId,
							})
							.from(schema.oauthRefreshToken)
							.where(eq(schema.oauthRefreshToken.token, hashed))
							.get();
						if (stored) {
							// A row with lineage answers only through the approval that authorized it. Rows
							// before lineage keep the referenceId boundary: one client can hold an operator
							// consent and one consent per pinned workspace for the same person.
							const consents =
								typeof stored.consentId === "string"
									? await config.db
											.select({ scopes: schema.oauthConsent.scopes })
											.from(schema.oauthConsent)
											.where(
												and(
													eq(schema.oauthConsent.id, stored.consentId),
													eq(schema.oauthConsent.userId, stored.userId),
													eq(schema.oauthConsent.clientId, stored.clientId),
												),
											)
									: await config.db
											.select({ scopes: schema.oauthConsent.scopes })
											.from(schema.oauthConsent)
											.where(
												and(
													eq(schema.oauthConsent.userId, stored.userId),
													eq(schema.oauthConsent.clientId, stored.clientId),
													stored.referenceId === null
														? isNull(schema.oauthConsent.referenceId)
														: eq(schema.oauthConsent.referenceId, stored.referenceId),
												),
											);
							const current = new Set(consents.flatMap((row) => stringsOf(row.scopes)));
							if (!current.has("offline_access")) {
								throw new APIError("BAD_REQUEST", {
									error: "invalid_grant",
									error_description: "the consent no longer allows offline access",
								} as never);
							}
							const held = stringsOf(stored.scopes);
							// A scope the client asks for scopes down from what it holds (RFC 6749
							// §6); either way the answer may not exceed the consent that remains.
							const requested: string[] =
								typeof ctx.body?.scope === "string" && ctx.body.scope !== ""
									? ctx.body.scope.split(" ")
									: held;
							const narrowed = requested.filter((scope) => current.has(scope));
							if (narrowed.join(" ") !== requested.join(" ")) {
								return {
									context: {
										body: { ...ctx.body, scope: narrowed.join(" ") },
									},
								};
							}
						}
					}
				}
				if (ctx.path === "/update-user") return { context: { body: validRename(ctx.body) } };
				if (ctx.path === "/sign-up/email") {
					// Before Better Auth looks for an account with the address, which would tell someone
					// on a closed server which addresses have one.
					const address: unknown = ctx.body?.email;
					if (typeof address === "string" && !(await mayMakeAccount(config.db, address))) {
						throw APIError.from("FORBIDDEN", SIGN_UP_CLOSED);
					}
					return { context: { body: { name: validName(ctx.body?.name) } } };
				}
				if (ctx.path === "/organization/invite-member") {
					const address: unknown = ctx.body?.email;
					if (typeof address !== "string") return;
					const email = address.trim().toLowerCase();
					// OAuth accounts can keep their provider's casing, while Better Auth compares the
					// lower-cased invitation exactly. Match the member case-insensitively before it does.
					const session = await sessionOf(ctx);
					// Better Auth uses the active organization for an empty ID as well as an omitted one.
					const requestedId: unknown = ctx.body?.organizationId;
					const organizationId =
						(requestedId === "" ? undefined : requestedId) ?? session?.session.activeOrganizationId;
					if (session && typeof organizationId === "string" && v.is(configReaders.invitee, email)) {
						// Asking again makes a new invitation where the old one no longer counts.
						if (await mayStillInvite(config.db, organizationId, session.user.id)) {
							await endUncountedInvitations(config.db, organizationId, email);
						}
						const inviter = await config.db
							.select({ role: schema.member.role })
							.from(schema.member)
							.where(
								and(
									eq(schema.member.organizationId, organizationId),
									eq(schema.member.userId, session.user.id),
								),
							)
							.get();
						const existing =
							inviter && canInvite(inviter.role)
								? await config.db
										.select({ id: schema.member.id })
										.from(schema.member)
										.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
										.where(
											and(
												eq(schema.member.organizationId, organizationId),
												eq(sql`lower(${schema.user.email})`, email),
											),
										)
										.get()
								: null;
						if (existing) {
							throw new APIError("BAD_REQUEST", {
								code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION",
								message: "User is already a member of this organization",
							});
						}
					}
					return { context: { body: { ...ctx.body, email } } };
				}
				// Whoever knew the old password may be why it is changing, and may be the one asking.
				if (ctx.path === "/change-password") {
					return { context: { body: { revokeOtherSessions: true } } };
				}
				if (ctx.path !== "/organization/list-invitations") return;
				// Better Auth lets every member list invitations. Where accounts cannot verify their
				// email (a server without email), an invitation's id is enough to accept it with a
				// new account under the invited address, so only those who can invite see the ids.
				const session = await sessionOf(ctx);
				const organizationId: unknown =
					ctx.query?.organizationId ?? session?.session.activeOrganizationId;
				if (!session || typeof organizationId !== "string") return;
				const membership = await config.db
					.select({ role: schema.member.role })
					.from(schema.member)
					.where(
						and(
							eq(schema.member.organizationId, organizationId),
							eq(schema.member.userId, session.user.id),
						),
					)
					.get();
				if (membership && !canInvite(membership.role)) {
					throw new APIError("FORBIDDEN", { message: "Only admins can see invitations" });
				}
			}),
			after: createAuthMiddleware(async (ctx) => {
				// Leaving runs no organization hook, so what the member row held is forgotten here,
				// from the row the path answers with; removal has `afterRemoveMember` below.
				if (ctx.path === "/organization/leave" && config.onMemberGone) {
					const left = v.safeParse(configReaders.leftMember, ctx.context.returned);
					if (left.success) await config.onMemberGone(left.output.organizationId, left.output.id);
				}
				if (ctx.path === "/organization/leave") {
					const left = v.safeParse(configReaders.leftMember, ctx.context.returned);
					const leaver = left.success ? await getSessionFromCtx(ctx) : null;
					if (left.success && leaver) {
						await endInvitationsOf(config.db, left.output.organizationId, leaver.user.id);
					}
				}
				if (isAuditedPath(ctx.path)) {
					// Leaving keeps the session, so whoever left is still known here.
					const session = await getSessionFromCtx(ctx);
					if (!session) return;
					await ctx.context.runInBackgroundOrAwait(
						audit(ctx.path, session.user.id, ctx.context.returned, ctx.body, ctx.request),
					);
					return;
				}
				if (ctx.path !== "/change-password") return;
				await ctx.context.runInBackgroundOrAwait(
					tellOfChangedPassword(ctx.context.returned, mailer),
				);
			}),
		},
		plugins: [
			...(config.allowPasswordTry
				? [
						passwordTries(config.allowPasswordTry, (person) =>
							tellOfSpentTries(person, mailer, config.allowSpentTriesEmail),
						),
					]
				: []),
			organization({
				invitationExpiresIn: INVITATION_LIFETIME_SECONDS,
				// A new workspace is refused once this person owns MAX_OWNED_WORKSPACES; the ones they
				// have stay, and joining others is not counted.
				organizationLimit: async (user) =>
					(await ownedWorkspaces(config.db, user.id)) >= MAX_OWNED_WORKSPACES,
				// Proving the invited address is what makes an invitation safe to hold: without it,
				// anyone with the link can sign up under that address and join. Servers without
				// email cannot verify anyone, so there the list-invitations hook above guards the ids.
				requireEmailVerificationOnInvitation: Boolean(mailer),
				...(mailer && {
					sendInvitationEmail: async (
						{ id, email, organization, inviter, invitation },
						request,
					) => {
						// Invitations carry text the inviter chose to any address, from our domain. Only
						// people who proved they own their address send them, and only so many a day;
						// everyone else shares the link by hand, as before.
						if (!inviter.user.emailVerified) return;
						const origin = appOrigin(config.baseURL, request);
						if (!origin) return;
						// Counted here, as one goes out, so that nothing that skips it uses the allowance.
						if (
							config.allowInvitationEmail &&
							!(await config.allowInvitationEmail(inviter.user.id, inviter.user.createdAt))
						) {
							console.warn("auth: invitation email skipped, daily limit reached");
							return;
						}
						await mailer.send({
							to: email,
							...invitationEmail({
								inviter: { name: inviter.user.name, email: inviter.user.email },
								workspace: organization.name,
								url: invitationLink(origin, id),
								expiresAt: new Date(invitation.expiresAt).getTime(),
							}),
						});
					},
				}),
				organizationHooks: {
					beforeCreateOrganization: async ({ organization }) => {
						assertSlug(organization.slug ?? "");
					},
					afterCreateOrganization: async ({ organization }) => {
						await config.onWorkspaceCreated?.(organization.id);
					},
					beforeUpdateOrganization: async ({ organization }) => {
						if (organization.slug) assertSlug(organization.slug);
					},
					// The plugin deletes the members first, which the owner trigger would refuse. With the
					// workspace gone they follow by cascade, and the plugin finds nothing left to delete.
					// The note goes in the same batch, so what its objects hold is deleted even when
					// the request can't finish it ("Deleting a workspace" in docs/architecture.md).
					beforeDeleteOrganization: async ({ organization }) => {
						await config.db.batch([
							config.db
								.insert(schema.workspaceDeletion)
								.values({ workspaceId: organization.id, deletedAt: Date.now() })
								.onConflictDoNothing(),
							config.db
								.delete(schema.organization)
								.where(eq(schema.organization.id, organization.id)),
						]);
					},
					afterDeleteOrganization: async ({ organization }) => {
						await config.onWorkspaceDeleted?.(organization.id);
					},
					// Every removal, by a person or through `auth.api`, with the row it deleted.
					afterRemoveMember: async ({ member }) => {
						await endInvitationsOf(config.db, member.organizationId, member.userId);
						await config.onMemberGone?.(member.organizationId, member.id);
					},
					afterUpdateMemberRole: async ({ member }) => {
						await endInvitationsOf(config.db, member.organizationId, member.userId);
					},
					beforeAcceptInvitation: async ({ invitation }) => {
						const { organizationId, inviterId, role } = invitation;
						if (!(await mayStillInvite(config.db, organizationId, inviterId))) {
							throw APIError.from("FORBIDDEN", INVITER_GONE);
						}
						if (!(await mayStillInvite(config.db, organizationId, inviterId, role))) {
							throw APIError.from("FORBIDDEN", INVITER_NOT_OWNER);
						}
					},
				},
			}),
			confirmAddress(),
			deleteAccount({
				db: config.db,
				mailer,
				onAccountDeleted: config.onAccountDeleted,
			}),
			deploymentPlugin({ db: config.db, hasProvider: Boolean(config.oidc) }),
			...(config.oidc ? oidcSignIn(config.db, config.oidc) : []),
			...(config.externalMcpResource
				? [externalWorkspaceConsent({ db: config.db, secret: config.secret })]
				: []),
			...(config.mcpResource
				? [
						// Signs access tokens; the MCP endpoint verifies them against its JWKS. Sessions
						// are not turned into JWTs: tokens come only from the OAuth flow.
						jwt({ disableSettingJwtHeader: true }),
						mcp({
							resource: config.mcpResource,
							...(config.externalMcpResource && {
								resources: [
									{
										identifier: config.mcpResource,
										allowedScopes: [
											"openid",
											"profile",
											"email",
											"offline_access",
											MCP_SCOPE,
											MCP_RUN_SCOPE,
											...codeScopes,
										],
									},
									{
										identifier: config.externalMcpResource,
										allowedScopes: [
											"openid",
											"profile",
											"email",
											"offline_access",
											EXTERNAL_MCP_SCOPE,
										],
									},
								],
								resourceSeedMode: "merge" as const,
								clientRegistrationDefaultResources: [config.externalMcpResource],
							}),
							loginPage: "/login",
							consentPage: "/oauth/consent",
							...(config.externalMcpResource && {
								postLogin: {
									page: "/oauth/workspace",
									consentReferenceId: async ({ user, session, scopes }) => {
										refuseMixedExternalScopes(scopes);
										if (!scopes.includes(EXTERNAL_MCP_SCOPE)) return undefined;
										const reference = await externalWorkspaceReference(config.db, user.id, session);
										if (!reference) throw new Error("Choose a workspace for external access");
										return reference;
									},
									shouldRedirect: async ({ user, session, scopes, isContinuation }) => {
										refuseMixedExternalScopes(scopes);
										if (!scopes.includes(EXTERNAL_MCP_SCOPE)) return false;
										if (!isContinuation) return true;
										return !(await externalWorkspaceReference(config.db, user.id, session));
									},
								},
							}),
							scopes: [
								"openid",
								"profile",
								"email",
								"offline_access",
								MCP_SCOPE,
								MCP_RUN_SCOPE,
								...codeScopes,
								...(config.externalMcpResource ? [EXTERNAL_MCP_SCOPE] : []),
							],
							extensions: [
								{
									claims: {
										accessToken: ({ scopes, resources, consentId }) => {
											if (typeof consentId !== "string") return {};
											const external =
												config.externalMcpResource !== undefined &&
												resources?.includes(config.externalMcpResource) === true;
											// A token that reads code always names its approval (AGT-324), so
											// /mcp can hold it to that one approval with or without the facade.
											if (!external && scopes.includes(MCP_CODE_SCOPE)) {
												return { consent_id: consentId };
											}
											if (!config.externalMcpResource) return {};
											const scope = external ? EXTERNAL_MCP_SCOPE : MCP_SCOPE;
											if (!scopes.includes(scope)) return {};
											return { consent_id: consentId };
										},
									},
								},
							],
							// MCP clients register themselves. Anyone can register a client, so the
							// consent page names where the grant will go, and consent is never skipped.
							allowDynamicClientRegistration: true,
							allowUnauthenticatedClientRegistration: true,
							clientRegistrationDefaultScopes: operatorDefaults,
							// Code is never a default: a client registers for it and the person approves it.
							clientRegistrationAllowedScopes: [
								MCP_RUN_SCOPE,
								...codeScopes,
								...(config.externalMcpResource ? [EXTERNAL_MCP_SCOPE] : []),
							],
							// Some clients leave out application_type; infer it from the redirect URIs.
							clientRegistrationDefaultApplicationType: "infer",
						}),
					]
				: []),
			...(config.mcpResource && config.cimd && config.cimd.enabled !== false
				? [
						cimd({
							fetchClientMetadataResource:
								config.cimd.fetchClientMetadataResource ?? fetchClientMetadataResource,
							metadataProfile: "mcp-2026-07-28",
						}),
					]
				: []),
			// Must stay last: forwards Set-Cookie headers from server-side auth calls.
			tanstackStartCookies(),
		],
	});
}

/** The request-local workspace the external consent hook pinned on this session object. */
function requestLocalExternalWorkspaceOf(session: unknown): unknown {
	const record = session as
		| { externalWorkspaceId?: unknown; session?: Record<string, unknown> }
		| undefined;
	return record?.externalWorkspaceId ?? record?.session?.externalWorkspaceId;
}

/** The request-local pinned workspace, when the person really belongs to it. Never the row's active workspace: without the consent hook's own value the request must fail closed. */
export async function externalWorkspaceReference(
	db: Database,
	userId: string,
	session: unknown,
): Promise<string | undefined> {
	const workspaceId = requestLocalExternalWorkspaceOf(session);
	if (typeof workspaceId !== "string" || !workspaceId) return undefined;
	const membership = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, workspaceId), eq(schema.member.userId, userId)))
		.get();
	return membership ? workspaceId : undefined;
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * What the public demo refuses from a browser: every way to make an account or sign in, every
 * change to one, inviting anyone (an invitation names a real address), making more workspaces,
 * and the server's own settings, which no visitor runs.
 */
export const DEMO_BLOCKED_PATHS: ReadonlySet<string> = new Set([
	"/sign-up/email",
	"/sign-in/email",
	"/sign-in/social",
	"/sign-in/oauth2",
	"/request-password-reset",
	"/reset-password",
	"/send-verification-email",
	"/change-email",
	"/change-password",
	"/update-user",
	"/delete-user",
	DELETE_ACCOUNT,
	CONFIRM_ADDRESS,
	READ_LINK,
	"/organization/create",
	"/organization/invite-member",
]);

function isDemoBlocked(path: string): boolean {
	return DEMO_BLOCKED_PATHS.has(path) || path.startsWith("/deployment/");
}

/** What a client may send to an auth path that has no rule of its own: Better Auth's default. */
export const DEFAULT_AUTH_LIMIT = { window: 10, max: 100 };

export { EXTERNAL_MCP_SCOPE, MCP_CODE_SCOPE, MCP_RUN_SCOPE, MCP_SCOPE } from "./scopes";

const EXTERNAL_GRANT_SCOPES = new Set([
	"openid",
	"profile",
	"email",
	"offline_access",
	EXTERNAL_MCP_SCOPE,
]);

/** External read access is never one scope among operator scopes: the consent must mean exactly one thing. */
function refuseMixedExternalScopes(scopes: readonly string[]) {
	if (!scopes.includes(EXTERNAL_MCP_SCOPE)) return;
	if (scopes.some((scope) => !EXTERNAL_GRANT_SCOPES.has(scope))) {
		throw mixedAccessError();
	}
}

function mixedAccessError() {
	return new APIError("BAD_REQUEST", {
		message: "External read access cannot be combined with operator access",
	});
}

export const INVITATION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

/** How long an emailed verification link works. */
export const VERIFICATION_LIFETIME_SECONDS = 24 * 60 * 60;

/** What the auth hooks read from Better Auth's requests and answers. */
export const configReaders = {
	/** An address worth looking for among a workspace's members before Better Auth invites it. */
	invitee: emailAddress(),
	/** The member row `/organization/leave` answers with. */
	leftMember: object({ id: string(), organizationId: string() }),
	/** Whose role `/organization/update-member-role` is about to change. */
	roleChange: object({ memberId: string() }),
	/** Which workspace `/organization/update` is about to rename. */
	workspaceUpdate: object({ organizationId: string() }),
};

/**
 * Workspaces one person may own (SEC-141). Each is its own set of Durable Objects; a person keeps a
 * handful, so twenty leaves room while accounts, which are free, cannot make them without end.
 */
export const MAX_OWNED_WORKSPACES = 20;

/** How many workspaces this person owns, whatever else they are in them. */
export async function ownedWorkspaces(db: AuthConfig["db"], userId: string): Promise<number> {
	const [row] = await db
		.select({ n: count() })
		.from(schema.member)
		.where(
			and(
				eq(schema.member.userId, userId),
				// A member can hold several roles, kept as "owner,admin".
				sql`instr(',' || ${schema.member.role} || ',', ',owner,') > 0`,
			),
		);
	return row?.n ?? 0;
}

/** How many invitation emails one person can send in a day. More invitations still work as links. */
export const INVITATION_EMAILS_PER_DAY = 100;

/**
 * An account made less than a day ago sends this many in its first day (SEC-141): accounts are free,
 * and a new one inviting a hundred strangers at once is not how people start. More still work as links.
 */
export const FIRST_DAY_INVITATION_EMAILS = 10;

/** What an audited change is about to replace: a member's role, or the workspace's name and slug. */
async function replacedFor(
	db: Database,
	path: string,
	body: unknown,
): Promise<Replaced | undefined> {
	if (path === "/organization/update-member-role") {
		const memberId = v.safeParse(configReaders.roleChange, body);
		if (!memberId.success) return undefined;
		const row = await db
			.select({ role: schema.member.role })
			.from(schema.member)
			.where(eq(schema.member.id, memberId.output.memberId))
			.get();
		return row && { role: row.role };
	}
	if (path === "/organization/update") {
		const target = v.safeParse(configReaders.workspaceUpdate, body);
		if (!target.success) return undefined;
		const row = await db
			.select({ name: schema.organization.name, slug: schema.organization.slug })
			.from(schema.organization)
			.where(eq(schema.organization.id, target.output.organizationId))
			.get();
		return row && { name: row.name, slug: row.slug };
	}
	return undefined;
}

/** Owners and admins can invite, matching Better Auth's default access control. */
/** Where links in email point: the pinned base URL, or the host the request came to. */
function appOrigin(baseURL: string | undefined, request: Request | undefined) {
	if (baseURL) return new URL(baseURL).origin;
	return request ? new URL(request.url).origin : undefined;
}

/** Workspace slugs are URL segments, so they must not collide with app routes. */
function assertSlug(slug: string) {
	const problem = slugProblem(slug);
	if (problem) throw new APIError("BAD_REQUEST", { message: problem });
}
