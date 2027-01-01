import { env } from "cloudflare:workers";
import { normalizeIP } from "@better-auth/core/utils/ip";
import { objectsIn } from "@gateweave/agents-registry";
import type { BetterAuthRateLimitOptions } from "better-auth";
import { DEFAULT_AUTH_LIMIT, INVITATION_EMAILS_PER_DAY } from "../auth/config";
import type { Mailer } from "../email/mailer";
import { deploymentJurisdiction } from "../jurisdiction";
import { type Decision, LocalLimiter, type Rule } from "./gcra";

export { RateLimiter } from "./durable-object";

/**
 * Each auth rule also gets an hourly allowance of this many times its burst, so a client cannot
 * keep going by pacing itself to the short window: sign-in attempts are held to 60 an hour
 * instead of 3 every 10 seconds, which would be 1,080.
 */
export const HOURLY_MULTIPLE = 20;

/**
 * Emails one address can be sent: 5 at once, refilling over an hour, within 10 that refill over a
 * day. Notices and the other emails are counted apart, each against this allowance.
 */
export const EMAILS_PER_RECIPIENT: Rule[] = [
	{ window: 60 * 60, max: 5 },
	{ window: 24 * 60 * 60, max: 10 },
];

/**
 * Demo sandboxes one client network can open: 20 at once, refilling over an hour, within 100 a
 * day. Generous on purpose: carrier-grade NAT and offices put many visitors behind one IPv4
 * address, and a sandbox costs little, since its agents answer from a script.
 */
export const DEMO_STARTS_PER_ADDRESS: Rule[] = [
	{ window: 60 * 60, max: 20 },
	{ window: 24 * 60 * 60, max: 100 },
];

/**
 * Counts one demo sandbox against a client address. IPv6 addresses count per /64, the way
 * Better Auth keys its own limits, because one visitor can pick any address in their /64.
 */
export function limitDemoStarts(address: string): Promise<Decision> {
	return consumeDurably(
		`demo:${normalizeIP(address, { ipv6Subnet: 64 })}`,
		DEMO_STARTS_PER_ADDRESS,
	);
}

/**
 * Deliveries one client may post to triggers in a short while. Each trigger holds its own runs
 * to its limits once a delivery is signed; this stops a flood of unsigned ones earlier, before
 * they reach the database or a registry.
 */
export const TRIGGER_REQUESTS: Rule[] = [{ window: 10, max: 60 }];

/**
 * Passwords one person's sessions can offer, from however many addresses: 10 at once, refilling over
 * an hour, within 30 that refill over a day. Someone who has forgotten theirs will have gone for a
 * reset long before this.
 */
export const PASSWORD_TRIES_PER_PERSON: Rule[] = [
	{ window: 60 * 60, max: 10 },
	{ window: 24 * 60 * 60, max: 30 },
];

/** Whether someone signed in as this person may offer another password, wherever from. */
export async function allowPasswordTry(userId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(`password-try:${userId}`, PASSWORD_TRIES_PER_PERSON);
	return allowed;
}

/** Emails one person gets about those tries running out: one a day, since each says the same. */
export const SPENT_TRIES_EMAILS_PER_PERSON: Rule[] = [{ window: 24 * 60 * 60, max: 1 }];

/** Whether this person may be emailed about those tries running out. Counts this one if so. */
export async function allowSpentTriesEmail(userId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(
		`password-tries-told:${userId}`,
		SPENT_TRIES_EMAILS_PER_PERSON,
	);
	return allowed;
}

/** Invitation emails one person can send: `INVITATION_EMAILS_PER_DAY`, refilling over a day. */
export const INVITATION_EMAILS_PER_PERSON: Rule[] = [
	{ window: 24 * 60 * 60, max: INVITATION_EMAILS_PER_DAY },
];

/** Whether this person may send another invitation by email. Counts this one if so. */
export async function allowInvitationEmail(userId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(
		`invitation-email:${userId}`,
		INVITATION_EMAILS_PER_PERSON,
	);
	return allowed;
}

const local = new LocalLimiter();

/**
 * Counts a client's posts to triggers in this isolate, which costs nothing per request. An
 * attacker spread over isolates gets further, and is still stopped by the signature.
 */
export function limitTriggerRequests(client: string): Decision {
	return local.consume(`trigger:${client}`, TRIGGER_REQUESTS, Date.now());
}

/**
 * Better Auth's rate limit storage. Better Auth counts per client address and path. Paths with
 * a rule of their own (sign-in, sign-up, password reset, invitations, OAuth) are counted in a
 * Durable Object, so their limits hold across every isolate and location; in memory, each
 * isolate would give an attacker a fresh allowance. Everything else, mostly session checks,
 * keeps the default limit in this isolate, which costs nothing per request.
 */
/**
 * The wall-clock millisecond time a test pins the in-isolate limiter to, or undefined for real
 * time. Tests-only like EXTERNAL_MCP_RATE_LIMIT_NOW: honored only where the harness marks the
 * deployment, because a pinned past time would switch the limits off and a future one would
 * lock clients out. With time frozen no allowance ever refills, so a limit's overflow is
 * independent of how fast or slow the requests happen to be paced.
 */
function localPin(): number | undefined {
	const settings = env as unknown as Record<string, string | undefined>;
	const setting = settings.AUTH_RATE_LIMIT_NOW;
	if (!setting) return undefined;
	if (!settings.AGENTS_TEST_HARNESS) {
		console.error("rate limit: AUTH_RATE_LIMIT_NOW is tests-only, ignoring it");
		return undefined;
	}
	const pinned = Number(setting);
	return Number.isFinite(pinned) ? pinned : undefined;
}

export const authRateLimits: NonNullable<BetterAuthRateLimitOptions["customStorage"]> = {
	async consume(key, rule) {
		if (rule.window === DEFAULT_AUTH_LIMIT.window && rule.max === DEFAULT_AUTH_LIMIT.max) {
			return local.consume(key, [rule], localPin() ?? Date.now());
		}
		return consumeDurably(`auth:${key}`, [
			rule,
			{ window: 60 * 60, max: rule.max * HOURLY_MULTIPLE },
		]);
	},
};

/**
 * Caps how many emails any one address gets, however many clients ask for them. Over the cap,
 * an email is dropped without telling the requester, as a reset for an unknown address is. A
 * notice is refused with an error instead, since nobody asked for it and it counts as unsent.
 */
export function limitRecipients(mailer: Mailer | undefined): Mailer | undefined {
	if (!mailer) return undefined;
	return {
		async send(email) {
			const { allowed } = await consumeDurably(
				`${email.notice ? "notice" : "email"}:${email.to.trim().toLowerCase()}`,
				EMAILS_PER_RECIPIENT,
			);
			if (!allowed) {
				if (email.notice) throw new Error("email: over this address's allowance for notices");
				console.warn("email: not sent, this address got too many emails recently");
				return;
			}
			await mailer.send(email);
		},
	};
}

/**
 * External MCP calls one OAuth client may make as one person, and in one workspace. Reads are
 * cheap, but a compromised client must not turn them into a Durable Object or database flood.
 */
export const EXTERNAL_MCP_CALLS_PER_CLIENT_USER: Rule[] = [
	{ window: 60, max: 60 },
	{ window: 24 * 60 * 60, max: 1000 },
];
export const EXTERNAL_MCP_CALLS_PER_CLIENT_WORKSPACE: Rule[] = [
	{ window: 60, max: 30 },
	{ window: 24 * 60 * 60, max: 500 },
];

/**
 * Refused external calls are evidence, but a refused caller must not turn each repeated request
 * into another database write. The first refusal of each constant kind in a minute is audited;
 * the rest only consume the caller's existing request allowance. Kinds are fixed by the server,
 * never taken from a tool name or other attacker-controlled input.
 */
export const EXTERNAL_MCP_REFUSAL_AUDITS: Rule[] = [{ window: 60, max: 1 }];

/** Whether this refusal may write its audit row. Keys are scoped to the approved workspace. */
export async function allowExternalMcpRefusalAudit(
	clientId: string,
	userId: string,
	workspaceId: string,
	kind: "hidden-tool" | "rate-limit" | "workspace",
): Promise<boolean> {
	const pinned = externalMcpPin();
	return (
		await consumeDurably(
			`external-mcp-refusal-audit:${clientId}:${userId}:${workspaceId}:${kind}`,
			EXTERNAL_MCP_REFUSAL_AUDITS,
			pinned,
		)
	).allowed;
}

/** Counts one external MCP tool call. Ids are hashed before they become object names. */
export async function allowExternalMcpCall(
	clientId: string,
	userId: string,
	workspaceId: string | null,
): Promise<boolean> {
	const pinned = externalMcpPin();
	const byUser = await consumeDurably(
		`external-mcp-user:${clientId}:${userId}`,
		EXTERNAL_MCP_CALLS_PER_CLIENT_USER,
		pinned,
	);
	if (!byUser.allowed) return false;
	if (!workspaceId) return true;
	return (
		await consumeDurably(
			`external-mcp-workspace:${clientId}:${workspaceId}`,
			EXTERNAL_MCP_CALLS_PER_CLIENT_WORKSPACE,
			pinned,
		)
	).allowed;
}

/**
 * Counts in the Durable Object alone, with no fallback: for limits that must fail closed, such as
 * reading code over MCP (AGT-324). It throws when the object cannot be reached, and the caller
 * refuses the request; every other limit keeps counting in the isolate instead.
 */
export async function consumeStrictly(key: string, rules: Rule[]): Promise<Decision> {
	const limiters = objectsIn(env.RATE_LIMITER, deploymentJurisdiction());
	return limiters.getByName(await sha256(key)).consume(rules);
}

/**
 * The clock external MCP quota tests pin, or undefined for the object's own wall clock. The
 * setting is tests-only: it is honored only where the harness marks the deployment, because a
 * pinned past time would switch the quotas off and a future one would lock clients out.
 */
function externalMcpPin(): number | undefined {
	const settings = env as unknown as Record<string, string | undefined>;
	const setting = settings.EXTERNAL_MCP_RATE_LIMIT_NOW;
	if (!setting) return undefined;
	if (!settings.AGENTS_TEST_HARNESS) {
		console.error("rate limit: EXTERNAL_MCP_RATE_LIMIT_NOW is tests-only, ignoring it");
		return undefined;
	}
	const pinned = Number(setting);
	return Number.isFinite(pinned) ? pinned : undefined;
}

async function consumeDurably(key: string, rules: Rule[], pinned?: number): Promise<Decision> {
	try {
		// Keys hold addresses, so they are hashed before they become Durable Object names, which
		// the dashboard can show.
		// Counted where the deployment keeps workspaces, as the keys hold addresses.
		const limiters = objectsIn(env.RATE_LIMITER, deploymentJurisdiction());
		return await limiters.getByName(await sha256(key)).consume(rules, pinned);
	} catch (error) {
		// Counting in this isolate alone is weaker, but better than refusing everyone or no one.
		console.error("rate limit: Durable Object unavailable, counting in this isolate", error);
		return local.consume(key, rules, pinned ?? Date.now());
	}
}

/**
 * Spends from a fixed-period budget in the Durable Object, with no fallback: see
 * `RateLimiter.spend`. Throws when the object cannot be reached, and the caller refuses.
 */
export async function spendStrictly(
	key: string,
	max: number,
	cost: number,
	resetAt: number,
): Promise<Decision> {
	const limiters = objectsIn(env.RATE_LIMITER, deploymentJurisdiction());
	return limiters.getByName(await sha256(key)).spend(max, cost, resetAt);
}

async function sha256(text: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
