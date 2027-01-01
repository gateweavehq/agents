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

type InvitationStorage = Pick<Storage, "getItem" | "setItem" | "removeItem"> &
	Partial<Pick<Storage, "key" | "length">>;

function parseStored(text: string): StoredInvitation | undefined {
	try {
		const stored = JSON.parse(text) as StoredInvitation;
		if (typeof stored.id !== "string" || typeof stored.expiresAt !== "number") return undefined;
		return stored;
	} catch {
		return undefined;
	}
}

function invitationKeysIn(storage: InvitationStorage): string[] {
	try {
		if (typeof storage.key !== "function" || typeof storage.length !== "number") return [];
		return Array.from({ length: storage.length }, (_, index) => storage.key?.(index)).filter(
			(key): key is string =>
				typeof key === "string" && (key === LEGACY_STORAGE_KEY || key.startsWith(STORAGE_PREFIX)),
		);
	} catch {
		return [];
	}
}

/** Abandoned flow entries are pruned by their own deadline; live sibling flows stay untouched. */
function pruneExpiredIn(storage: InvitationStorage | undefined, now: number): void {
	if (!storage) return;
	for (const key of invitationKeysIn(storage)) {
		try {
			const text = storage.getItem(key);
			if (!text) continue;
			const stored = parseStored(text);
			if (stored && stored.expiresAt <= now) storage.removeItem(key);
		} catch {
			// A browser that refuses storage has nothing to prune.
		}
	}
}

function rememberIn(
	storage: InvitationStorage | undefined,
	id: string,
	flow: string | undefined,
	now: number,
	expiresAt = now + LIFETIME_MS,
): boolean {
	const value: StoredInvitation = { id, expiresAt };
	try {
		if (!storage) return false;
		pruneExpiredIn(storage, now);
		storage.setItem(keyFor(flow), JSON.stringify(value));
		return true;
	} catch {
		return false;
	}
}

function clearIn(storage: InvitationStorage | undefined, flow?: string): void {
	try {
		storage?.removeItem(keyFor(flow));
	} catch {
		// A browser that refuses storage has nothing to clear.
	}
}

function readStoredRecord(
	storage: InvitationStorage | undefined,
	flow: string | undefined,
	now: number,
): StoredInvitation | undefined {
	pruneExpiredIn(storage, now);
	let text: string | null = null;
	try {
		text = storage?.getItem(keyFor(flow)) ?? null;
	} catch {
		return undefined;
	}
	if (!text) return undefined;
	const stored = parseStored(text);
	if (!stored || stored.expiresAt <= now) {
		clearIn(storage, flow);
		return undefined;
	}
	return stored;
}

function readStored(
	storage: InvitationStorage | undefined,
	flow: string | undefined,
	now: number,
): string | undefined {
	return readStoredRecord(storage, flow, now)?.id;
}

export type OpenedInvitation =
	| { kind: "malformed" }
	| { kind: "missing" }
	| { kind: "invitation"; invitationId: string; flow: string | undefined; handoffFailed: boolean };

/**
 * The page's browser-side open step, apart from the server preview: choose the fragment before the
 * handoff, keep it under its own flow when storage allows it, and remove it from the address exactly
 * once. Without a flow the legacy single-entry key is read, so a handoff made before flow handles
 * can finish.
 */
export function openInvitationLink(
	hash: string,
	flow: string | undefined,
	storage: InvitationStorage | undefined,
	clearAddress: (flow: string | undefined) => void,
	now = Date.now(),
): OpenedInvitation {
	const stored = readStoredRecord(storage, flow, now);
	const link = invitationForPage(hash, stored?.id);
	if (link.kind === "malformed") {
		clearIn(storage, flow);
		clearAddress(flow);
		return link;
	}
	if (link.kind === "missing") return link;
	let handoffFailed = false;
	let invitationFlow = flow;
	if (link.fromHash) {
		const nextFlow = newInvitationFlow();
		handoffFailed = !rememberIn(storage, link.fromHash, nextFlow, now);
		// A fresh fragment must not fall back to an unrelated legacy record when storage refuses it.
		invitationFlow = nextFlow;
		clearAddress(invitationFlow);
	} else if (!flow) {
		const nextFlow = newInvitationFlow();
		handoffFailed = !rememberIn(storage, link.invitationId, nextFlow, now, stored?.expiresAt);
		// Until its replacement exists, the legacy record is the only way back after a detour.
		invitationFlow = handoffFailed ? undefined : nextFlow;
		if (!handoffFailed) clearIn(storage);
		clearAddress(invitationFlow);
	}
	return {
		kind: "invitation",
		invitationId: link.invitationId,
		flow: invitationFlow,
		handoffFailed,
	};
}

/**
 * Keeps one browser handoff while sign-in, a social provider or email verification leaves this page.
 * localStorage, not sessionStorage, because an email link often opens a new tab. Without a flow the
 * legacy single-entry key is read, so a handoff made before flow handles can finish.
 */
export function rememberPendingInvitation(id: string, flow?: string, now = Date.now()): boolean {
	return rememberIn(storage(), id, flow, now);
}

export function readPendingInvitation(flow?: string, now = Date.now()): string | undefined {
	return readStored(storage(), flow, now);
}

export function clearPendingInvitation(flow?: string): void {
	clearIn(storage(), flow);
}

/**
 * For a session that ends here: drops every stored invitation. `keepId` names the one still being
 * answered, which has to reach the next sign-in.
 */
export function clearPendingInvitations(keepId?: string): void {
	const store = storage();
	if (!store) return;
	for (const key of invitationKeysIn(store)) {
		try {
			if (keepId && parseStored(store.getItem(key) ?? "")?.id === keepId) continue;
			store.removeItem(key);
		} catch {
			// A browser that refuses storage has nothing to clear.
		}
	}
}
