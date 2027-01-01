/**
 * The opaque tokens the code tools hand out (AGT-324): a pull request's snapshot, which
 * `read_file` takes in place of a branch, and a diff's cursor. Each is signed by the server and
 * bound to everything it was issued for: who asked, through which client and under which exact
 * approval, the installation, repository (its GitHub id too) and reader grant, the tool it is for,
 * the pull request, its head and base, and a digest of the options. A grant taken away and given
 * again has a new id, and so does an approval given again, so tokens from before stop working.
 * A token is never an access check of its own: every use runs the whole check again.
 * Free of `cloudflare:workers` imports; the caller hands in the server's secret.
 */
import {
	gtValue,
	integer,
	matching,
	minValue,
	number,
	object,
	picklist,
	pipe,
	string,
} from "@gateweave/agents-model/schema";
import type * as v from "valibot";
import { safeParse } from "valibot";

/** How long a token is good for. */
export const CODE_TOKEN_LIFETIME_MS = 15 * 60 * 1000;

const COMMIT = /^[0-9a-f]{40}$/;

const binding = {
	aud: picklist(["read_file", "read_pull_request_diff"]),
	uid: string(),
	cid: string(),
	/** The exact approval (OAuth consent) the token was issued under. */
	cons: string(),
	inst: string(),
	repo: string(),
	/** The repository's GitHub id: a link to another repository of the same name is another. */
	ext: string(),
	grant: string(),
	pr: pipe(integer(), gtValue(0)),
	head: pipe(string(), matching(COMMIT)),
	base: pipe(string(), matching(COMMIT)),
	/** A digest of the options a cursor was issued for, such as the paths asked. */
	opts: string(),
	/** Where a cursor goes on from. */
	at: pipe(integer(), minValue(0)),
};
export type CodeTokenBinding = v.InferOutput<ReturnType<typeof object<typeof binding>>>;

/** What a signed token carries: its binding and when it ends. Exported for its test. */
export const codeTokenPayload = object({ ...binding, exp: number() });

/** Who a token is for and on what: the part every kind of token is bound to. */
const holder = {
	uid: binding.uid,
	cid: binding.cid,
	cons: binding.cons,
	inst: binding.inst,
	repo: binding.repo,
	ext: binding.ext,
	grant: binding.grant,
};
export type CodeTokenHolder = v.InferOutput<ReturnType<typeof object<typeof holder>>>;

/**
 * A branch or tag's commit, as `list_tree` hands it to `read_file`. It names no pull request, so
 * it never reads as a pull request's snapshot, nor one of those as this.
 */
const treeSnapshot = object({
	...holder,
	kind: picklist(["tree"]),
	aud: picklist(["read_file"]),
	head: binding.head,
	/** The branch or tag the commit was resolved from, to name it in the answer. */
	ref: string(),
	exp: number(),
});

/** Where a list of pull requests goes on: the next page, and the numbers already given. */
const listCursor = object({
	...holder,
	aud: picklist(["list_pull_requests"]),
	opts: binding.opts,
	page: pipe(integer(), gtValue(1)),
	/** The numbers in base 36, joined by dots: hundreds of them still fit a cursor. */
	seen: string(),
	exp: number(),
});

/** The longest a token may be: a list's cursor holds every number the earlier pages gave. */
export const CODE_LIST_CURSOR_MAX = 8192;

const encoder = new TextEncoder();
/**
 * Each secret's key, made once for the isolate. Only a finished key is kept, never its promise: the
 * runtime settles a promise only in the request that made it, so one from a cancelled request would
 * leave every later request waiting. Requests at the same moment each make their own.
 */
const keys = new Map<string, CryptoKey>();

async function keyFor(secret: string): Promise<CryptoKey> {
	const kept = keys.get(secret);
	if (kept) return kept;
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(`gateweave-agents/code-mcp/${secret}`),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
	keys.set(secret, key);
	return key;
}

function toBase64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
	const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function sign(secret: string, value: object, now: number): Promise<string> {
	const payload = toBase64url(
		encoder.encode(JSON.stringify({ ...value, exp: now + CODE_TOKEN_LIFETIME_MS })),
	);
	const signature = await crypto.subtle.sign("HMAC", await keyFor(secret), encoder.encode(payload));
	return `${payload}.${toBase64url(new Uint8Array(signature))}`;
}

/** The payload, if this server signed it, it has that shape and it is unexpired. */
async function opened<T extends v.GenericSchema<unknown, { exp: number }>>(
	secret: string,
	token: string,
	schema: T,
	now: number,
	maxLength = 4096,
): Promise<v.InferOutput<T> | null> {
	const [payload, signature, ...rest] = token.split(".");
	if (!payload || !signature || rest.length > 0 || token.length > maxLength) return null;
	try {
		const valid = await crypto.subtle.verify(
			"HMAC",
			await keyFor(secret),
			fromBase64url(signature),
			encoder.encode(payload),
		);
		if (!valid) return null;
		const parsed = safeParse(schema, JSON.parse(new TextDecoder().decode(fromBase64url(payload))));
		return parsed.success && parsed.output.exp >= now ? parsed.output : null;
	} catch {
		// Not base64 or not JSON: not one of ours.
		return null;
	}
}

/** Whether every field of `expected` is the token's own. */
function boundTo(token: object, expected: object): boolean {
	const bound = token as Record<string, unknown>;
	return Object.entries(expected).every(([field, value]) => bound[field] === value);
}

export async function signCodeToken(
	secret: string,
	value: CodeTokenBinding,
	now = Date.now(),
): Promise<string> {
	return sign(secret, value, now);
}

/**
 * The token's binding, if this server signed it, it is unexpired, and it was issued for exactly
 * `expected`. A field left out of `expected` is read back instead of checked: a snapshot names
 * the pull request, head and base it is for. `aud` and who it was issued to are always checked.
 * Null for anything else.
 */
export async function readCodeToken(
	secret: string,
	token: string,
	expected: Pick<CodeTokenBinding, "aud"> & CodeTokenHolder & Partial<Omit<CodeTokenBinding, "at">>,
	now = Date.now(),
): Promise<CodeTokenBinding | null> {
	const read = await opened(secret, token, codeTokenPayload, now);
	if (!read) return null;
	const { exp: _exp, at, ...bound } = read;
	return boundTo(bound, expected) ? { ...bound, at } : null;
}

export async function signTreeSnapshot(
	secret: string,
	value: CodeTokenHolder & { head: string; ref: string },
	now = Date.now(),
): Promise<string> {
	return sign(secret, { ...value, kind: "tree", aud: "read_file" }, now);
}

/** The commit and ref of a `list_tree` snapshot issued to exactly `expected`, or null. */
export async function readTreeSnapshot(
	secret: string,
	token: string,
	expected: CodeTokenHolder,
	now = Date.now(),
): Promise<{ head: string; ref: string } | null> {
	const read = await opened(secret, token, treeSnapshot, now);
	return read && boundTo(read, expected) ? { head: read.head, ref: read.ref } : null;
}

export async function signListCursor(
	secret: string,
	value: CodeTokenHolder & { opts: string; page: number; seen: readonly number[] },
	now = Date.now(),
): Promise<string> {
	const seen = value.seen.map((number) => number.toString(36)).join(".");
	return sign(secret, { ...value, aud: "list_pull_requests", seen }, now);
}

/** Where a list's cursor goes on, if it was issued to exactly `expected`, or null. */
export async function readListCursor(
	secret: string,
	token: string,
	expected: CodeTokenHolder & { opts: string },
	now = Date.now(),
): Promise<{ page: number; seen: number[] } | null> {
	const read = await opened(secret, token, listCursor, now, CODE_LIST_CURSOR_MAX);
	if (!read || !boundTo(read, expected)) return null;
	const seen =
		read.seen === "" ? [] : read.seen.split(".").map((part) => Number.parseInt(part, 36));
	return { page: read.page, seen };
}
