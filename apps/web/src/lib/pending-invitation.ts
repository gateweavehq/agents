const LEGACY_STORAGE_KEY = "gateweave.agents.pendingInvitation";
const STORAGE_PREFIX = `${LEGACY_STORAGE_KEY}.`;
const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredInvitation {
	id: string;
	expiresAt: number;
}

function storage(): Storage | undefined {
	try {
		return window.localStorage;
	} catch {
		return undefined;
	}
}

function keyFor(flow: string | undefined): string {
	return flow ? `${STORAGE_PREFIX}${flow}` : LEGACY_STORAGE_KEY;
}

/** A random, non-secret handle for one invitation's path through sign-in and verification. */
export function newInvitationFlow(): string {
	return globalThis.crypto.randomUUID();
}

/** The invitation id in a fragment, decoded and bounded like the server-side validator. */
export function invitationIdFromHash(hash: string): string | undefined {
	if (!hash.startsWith("#")) return undefined;
	try {
		const id = decodeURIComponent(hash.slice(1));
		return id.length > 0 && id.length <= 128 && !id.includes("/") ? id : undefined;
	} catch {
		return undefined;
	}
}

export type InvitationLinkState =
	| { kind: "malformed" }
	| { kind: "missing" }
	| { kind: "invitation"; invitationId: string; fromHash?: string };

/** The invitation a fragment-only link asks the page to open, with legacy storage as fallback. */
export function invitationForPage(hash: string, stored: string | undefined): InvitationLinkState {
	const fromHash = invitationIdFromHash(hash);
	if (hash.length > 1 && !fromHash) return { kind: "malformed" };
	const invitationId = fromHash ?? stored;
	return invitationId ? { kind: "invitation", invitationId, fromHash } : { kind: "missing" };
}

/**
 * Keeps one browser handoff while sign-in, a social provider or email verification leaves this
 * page. localStorage, not sessionStorage, because an email link often opens a new tab. Without a
 * flow the legacy single-entry key is read, so a handoff made before flow handles can finish.
 */
export function rememberPendingInvitation(id: string, flow?: string, now = Date.now()): boolean {
	const value: StoredInvitation = { id, expiresAt: now + LIFETIME_MS };
	try {
		const local = storage();
		if (!local) return false;
		local.setItem(keyFor(flow), JSON.stringify(value));
		return true;
	} catch {
		return false;
	}
}

export function readPendingInvitation(flow?: string, now = Date.now()): string | undefined {
	let text: string | null = null;
	try {
		text = storage()?.getItem(keyFor(flow)) ?? null;
	} catch {
		return undefined;
	}
	if (!text) return undefined;
	try {
		const stored = JSON.parse(text) as StoredInvitation;
		if (typeof stored.id !== "string" || typeof stored.expiresAt !== "number") throw new Error();
		if (stored.expiresAt <= now) throw new Error();
		return stored.id;
	} catch {
		clearPendingInvitation(flow);
		return undefined;
	}
}

export function clearPendingInvitation(flow?: string): void {
	try {
		storage()?.removeItem(keyFor(flow));
	} catch {
		// A browser that refuses storage has nothing to clear.
	}
}
