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

const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

function keyFor(secret: string) {
	let key = keys.get(secret);
	if (!key) {
		key = crypto.subtle.importKey(
			"raw",
			encoder.encode(`gateweave-agents/code-mcp/${secret}`),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign", "verify"],
		);
		keys.set(secret, key);
	}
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

export async function signCodeToken(
	secret: string,
	value: CodeTokenBinding,
	now = Date.now(),
): Promise<string> {
	const payload = toBase64url(
		encoder.encode(JSON.stringify({ ...value, exp: now + CODE_TOKEN_LIFETIME_MS })),
	);
	const signature = await crypto.subtle.sign("HMAC", await keyFor(secret), encoder.encode(payload));
	return `${payload}.${toBase64url(new Uint8Array(signature))}`;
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
	expected: Pick<
		CodeTokenBinding,
		"aud" | "uid" | "cid" | "cons" | "inst" | "repo" | "ext" | "grant"
	> &
		Partial<Omit<CodeTokenBinding, "at">>,
	now = Date.now(),
): Promise<CodeTokenBinding | null> {
	const [payload, signature, ...rest] = token.split(".");
	if (!payload || !signature || rest.length > 0 || token.length > 4096) return null;
	try {
		const valid = await crypto.subtle.verify(
			"HMAC",
			await keyFor(secret),
			fromBase64url(signature),
			encoder.encode(payload),
		);
		if (!valid) return null;
		const parsed = safeParse(
			codeTokenPayload,
			JSON.parse(new TextDecoder().decode(fromBase64url(payload))),
		);
		if (!parsed.success || parsed.output.exp < now) return null;
		const { exp: _exp, at, ...bound } = parsed.output;
		for (const [field, value] of Object.entries(expected)) {
			if (bound[field as keyof typeof bound] !== value) return null;
		}
		return { ...bound, at };
	} catch {
		// Not base64 or not JSON: not one of ours.
		return null;
	}
}
