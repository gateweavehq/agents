import {
	array,
	booleanLiteral,
	length,
	matching,
	maxLength,
	minLength,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";

const DEVIN_API = "https://api.devin.ai/v3";
const DEVIN_SEND_TIMEOUT_MS = 5_000;
const MESSAGE_BYTES = 16_000;
const ACKNOWLEDGMENT_BYTES = 64 * 1024;

const bindingId = pipe(string(), matching(/^[a-z][a-z0-9-]{0,31}$/));
const sessionId = pipe(string(), matching(/^devin-[A-Za-z0-9][A-Za-z0-9-]{8,127}$/));
const orgId = pipe(string(), matching(/^org-[A-Za-z0-9][A-Za-z0-9-]{8,127}$/));
const dispatchIdSchema = pipe(string(), matching(/^dsp_[0-9a-f]{32}$/));
const binding = strictObject({ bindingId, sessionId });
const senderConfig = strictObject({
	enabled: booleanLiteral(true),
	orgId,
	sessions: pipe(array(binding), length(2)),
});
const preparedDispatch = strictObject({
	orgId,
	bindingId,
	dispatchId: dispatchIdSchema,
	message: pipe(string(), minLength(1), maxLength(MESSAGE_BYTES)),
});

export type DevinMessageSenderBinding = Readonly<v.InferOutput<typeof binding>>;
export type DevinMessageSenderConfig = Readonly<
	Omit<v.InferOutput<typeof senderConfig>, "sessions"> & {
		sessions: readonly DevinMessageSenderBinding[];
	}
>;
export type PreparedDevinMessageDispatch = v.InferOutput<typeof preparedDispatch>;

export interface DevinMessageSenderEnv {
	AGENTS_DEVIN_MESSAGE_SENDER?: string;
	AGENTS_DEVIN_MESSAGE_SENDER_TOKEN?: string;
}

function distinctPins(input: v.InferOutput<typeof senderConfig>): boolean {
	const bindings = new Set<string>();
	const sessions = new Set<string>();
	for (const row of input.sessions) {
		if (bindings.has(row.bindingId) || sessions.has(row.sessionId)) return false;
		bindings.add(row.bindingId);
		sessions.add(row.sessionId);
	}
	return true;
}

function immutableSenderConfig(input: unknown): DevinMessageSenderConfig | null {
	const parsed = v.safeParse(senderConfig, input);
	if (!parsed.success || !distinctPins(parsed.output)) return null;
	for (const row of parsed.output.sessions) Object.freeze(row);
	Object.freeze(parsed.output.sessions);
	return Object.freeze(parsed.output) as DevinMessageSenderConfig;
}

/**
 * Reads the explicitly opted-in transport configuration. The JSON is a deployment secret because
 * it carries the two provider session ids; it is never persisted or returned by this module.
 */
export function readDevinMessageSenderConfig(
	setting: string | undefined,
): DevinMessageSenderConfig | null {
	if (!setting || setting.length > 2048) return null;
	try {
		return immutableSenderConfig(JSON.parse(setting));
	} catch {
		return null;
	}
}

export const DEVIN_DISPATCH_RECEIPT_PREFIX = "GW-DISPATCH-RECEIPT";
const receiptLine = /^GW-DISPATCH-RECEIPT (dsp_[0-9a-f]{32})$/;
const anyDispatchId = /(^|[^A-Za-z0-9_])dsp_[0-9a-f]{32}(?![A-Za-z0-9_])/;

/** The single receipt line shared by the outbound message and the provider-history reader. */
export function devinDispatchReceiptLine(dispatchId: string): string | null {
	return v.safeParse(dispatchIdSchema, dispatchId).success
		? `${DEVIN_DISPATCH_RECEIPT_PREFIX} ${dispatchId}`
		: null;
}

export const DEVIN_DISPATCH_TASK_PREFIX = "GW-DISPATCH-TASK";
const taskLine = /^GW-DISPATCH-TASK ([A-Za-z0-9][A-Za-z0-9._:-]{0,127})@([1-9][0-9]*)$/;

/**
 * The exact approved task key/revision line the outbound dispatch carries alongside its
 * receipt. The dispatcher sends the assignment it was approved for, not a bare receipt,
 * so a settled delivery can be verified against the durable claim's exact task.
 */
export function devinDispatchTaskLine(taskKey: string, taskRevision: number): string | null {
	return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(taskKey) &&
		Number.isInteger(taskRevision) &&
		taskRevision > 0
		? `${DEVIN_DISPATCH_TASK_PREFIX} ${taskKey}@${taskRevision}`
		: null;
}

/** Reads the task line of an outbound dispatch message, when it is well formed and unique. */
export function readDevinDispatchTask(
	messageText: string,
): { taskKey: string; taskRevision: number } | null {
	let task: { taskKey: string; taskRevision: number } | null = null;
	for (const line of messageText.split(/\r?\n/)) {
		if (!line.startsWith(DEVIN_DISPATCH_TASK_PREFIX)) continue;
		if (task !== null) return null;
		const match = taskLine.exec(line);
		if (!match?.[1] || !match[2]) return null;
		task = { taskKey: match[1], taskRevision: Number(match[2]) };
	}
	return task;
}

/**
 * Reads the only canonical receipt line in a message. Receipt-like malformed lines, repeated
 * lines and additional opaque dispatch ids anywhere in the message invalidate the receipt.
 */
export function readDevinDispatchReceipt(message: string): string | null {
	let receipt: string | null = null;
	for (const line of message.split(/\r?\n/)) {
		if (!line.startsWith(DEVIN_DISPATCH_RECEIPT_PREFIX)) continue;
		if (receipt !== null) return null;
		const match = receiptLine.exec(line);
		if (!match?.[1]) return null;
		receipt = match[1];
	}
	if (!receipt) return null;
	const withoutCanonical = message.replace(`${DEVIN_DISPATCH_RECEIPT_PREFIX} ${receipt}`, "");
	return withoutCanonical.includes(receipt) || anyDispatchId.test(withoutCanonical)
		? null
		: receipt;
}

export type DevinMessageSendOutcome =
	| {
			kind: "refused";
			reason:
				| "disabled"
				| "missing_credential"
				| "out_of_scope"
				| "invalid_dispatch"
				| "episode-evidence-retired";
	  }
	| { kind: "sent"; dispatchId: string }
	| { kind: "rejected"; status: number }
	| { kind: "ambiguous"; reason: "transport" | "unexpected_response" };

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function messageUrl(binding: DevinMessageSenderBinding, configuredOrgId: string): string {
	return `${DEVIN_API}/organizations/${encodeURIComponent(configuredOrgId)}/sessions/${encodeURIComponent(binding.sessionId)}/messages`;
}

async function readBoundedAcknowledgment(
	response: Response,
): Promise<{ sessionId: string; orgId: string } | null> {
	if (!response.body) return null;
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	let complete = false;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) {
				complete = true;
				break;
			}
			total += value.byteLength;
			if (total > ACKNOWLEDGMENT_BYTES) break;
			chunks.push(value);
		}
		if (!complete || total > ACKNOWLEDGMENT_BYTES) {
			await reader.cancel().catch(() => {});
			return null;
		}
		const bytes = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		const row = parsed as { session_id?: unknown; org_id?: unknown };
		return typeof row.session_id === "string" && typeof row.org_id === "string"
			? { sessionId: row.session_id, orgId: row.org_id }
			: null;
	} catch {
		await reader.cancel().catch(() => {});
		return null;
	}
}

/**
 * Sends one already prepared dispatch exactly once. The caller owns eligibility, the durable
 * attempt and reconciliation; this adapter never retries and never follows a redirect.
 */
export async function sendPreparedDevinMessage(
	dispatchInput: unknown,
	config: DevinMessageSenderConfig | null,
	token: string | undefined,
	fetchImplementation: FetchLike = fetch,
): Promise<DevinMessageSendOutcome> {
	const sender = immutableSenderConfig(config);
	if (!sender) return { kind: "refused", reason: "disabled" };
	if (!token) return { kind: "refused", reason: "missing_credential" };
	const parsed = v.safeParse(preparedDispatch, dispatchInput);
	if (!parsed.success) return { kind: "refused", reason: "invalid_dispatch" };
	const dispatch = parsed.output;
	const binding = sender.sessions.find((row) => row.bindingId === dispatch.bindingId);
	if (dispatch.orgId !== sender.orgId || !binding)
		return { kind: "refused", reason: "out_of_scope" };
	if (readDevinDispatchReceipt(dispatch.message) !== dispatch.dispatchId)
		return { kind: "refused", reason: "invalid_dispatch" };
	const requestOrgId = sender.orgId;
	const requestSessionId = binding.sessionId;

	let response: Response;
	try {
		response = await fetchImplementation(messageUrl(binding, requestOrgId), {
			method: "POST",
			headers: {
				accept: "application/json",
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ message: dispatch.message }),
			redirect: "manual",
			signal: AbortSignal.timeout(DEVIN_SEND_TIMEOUT_MS),
		});
	} catch {
		return { kind: "ambiguous", reason: "transport" };
	}
	if (response.status === 200) {
		const acknowledgment = await readBoundedAcknowledgment(response);
		return acknowledgment?.sessionId === requestSessionId && acknowledgment.orgId === requestOrgId
			? { kind: "sent", dispatchId: dispatch.dispatchId }
			: { kind: "ambiguous", reason: "unexpected_response" };
	}
	await response.body?.cancel().catch(() => {});
	if ([400, 401, 403, 404, 409, 410, 422].includes(response.status)) {
		return { kind: "rejected", status: response.status };
	}
	return { kind: "ambiguous", reason: "unexpected_response" };
}

/** Whether an outcome is uncertain enough that reconciliation, never transport retry, is required. */
export function devinMessageSendIsUncertain(outcome: DevinMessageSendOutcome): boolean {
	return outcome.kind === "ambiguous";
}

/** The sender's schemas, for the test that reads them as zod did. */
export const devinMessageSenderSchemas = {
	senderConfig,
	preparedDispatch,
	dispatchId: dispatchIdSchema,
};
