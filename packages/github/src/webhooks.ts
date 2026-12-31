import {
	boolean,
	gtValue,
	integer,
	isoDateTime,
	matching,
	object,
	pipe,
	string,
	union,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { encoder, fromHex } from "./encoding";

/**
 * True when `signature`, the `X-Hub-Signature-256` header, is the body's HMAC under the
 * webhook secret. WebCrypto's verify compares in constant time.
 */
export async function verifyWebhook(
	secret: string,
	body: string,
	signature: string | null,
): Promise<boolean> {
	const hex = signature?.match(/^sha256=([0-9a-f]{64})$/)?.[1];
	if (!hex) return false;
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	return crypto.subtle.verify("HMAC", key, fromHex(hex), encoder.encode(body));
}

const id = pipe(union([integer(), string()]), v.transform(String));
const sha = () => pipe(string(), matching(/^[0-9a-f]{40}$/));

/** The fields of webhook payloads the app reads. Everything else is ignored. */
export const webhookPayload = object({
	action: v.optional(string()),
	installation: v.optional(object({ id })),
	ref: v.optional(string()),
	after: v.optional(string()),
	before: v.optional(string()),
	repository: v.optional(
		object({
			id,
			default_branch: v.optional(string()),
			full_name: v.optional(string()),
		}),
	),
	pull_request: v.optional(
		object({
			number: pipe(integer(), gtValue(0)),
			state: string(),
			merged: v.optional(boolean()),
			draft: v.optional(boolean()),
			head: v.optional(
				object({
					sha: sha(),
					ref: v.optional(string()),
					repo: v.optional(object({ full_name: string() })),
				}),
			),
		}),
	),
	merge_group: v.optional(
		object({
			base_sha: sha(),
			base_ref: v.optional(string()),
			head_sha: sha(),
			head_ref: string(),
		}),
	),
	// A check_suite delivery's own facts. Its `pull_requests` list is left unread: it is empty
	// for forks and does not say which pull request the suite is about.
	check_suite: v.optional(
		object({
			id,
			head_sha: sha(),
			conclusion: v.optional(v.nullable(string())),
		}),
	),
	// What a pull_request_review delivery carries: the review's own id, the commit it was
	// submitted on and who submitted it. Everything else, including the text, stays unread.
	review: v.optional(
		object({
			id,
			commit_id: v.optional(sha()),
			state: v.optional(string()),
			submitted_at: v.optional(isoDateTime()),
			user: v.optional(
				object({
					id,
					type: v.optional(string()),
				}),
			),
		}),
	),
});
export type WebhookPayload = v.InferOutput<typeof webhookPayload>;
