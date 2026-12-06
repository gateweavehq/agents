import { z } from "zod";

const DEVIN_API = "https://api.devin.ai/v3";
const DEVIN_SEND_TIMEOUT_MS = 5_000;
const MESSAGE_BYTES = 16_000;

const bindingId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const sessionId = z.string().regex(/^devin-[A-Za-z0-9][A-Za-z0-9-]{8,127}$/);
const orgId = z.string().regex(/^org-[A-Za-z0-9][A-Za-z0-9-]{8,127}$/);
const binding = z.strictObject({ bindingId, sessionId });
const senderConfig = z.strictObject({
	enabled: z.literal(true),
	orgId,
	sessions: z.array(binding).length(2),
});
const preparedDispatch = z.strictObject({
	orgId,
	bindingId,
	dispatchId: z.string().regex(/^dsp_[0-9a-f]{32}$/),
	message: z.string().min(1).max(MESSAGE_BYTES),
});

export type DevinMessageSenderBinding = z.infer<typeof binding>;
export type DevinMessageSenderConfig = z.infer<typeof senderConfig>;
export type PreparedDevinMessageDispatch = z.infer<typeof preparedDispatch>;

export interface DevinMessageSenderEnv {
	AGENTS_DEVIN_MESSAGE_SENDER?: string;
	AGENTS_DEVIN_MESSAGE_SENDER_TOKEN?: string;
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
		const parsed = senderConfig.safeParse(JSON.parse(setting));
		if (!parsed.success) return null;
		const bindings = new Set<string>();
		const sessions = new Set<string>();
		for (const row of parsed.data.sessions) {
			if (bindings.has(row.bindingId) || sessions.has(row.sessionId)) return null;
			bindings.add(row.bindingId);
			sessions.add(row.sessionId);
		}
		return parsed.data;
	} catch {
		return null;
	}
}

export type DevinMessageSendOutcome =
	| {
			kind: "refused";
			reason: "disabled" | "missing_credential" | "out_of_scope" | "invalid_dispatch";
	  }
	| { kind: "sent"; dispatchId: string }
	| { kind: "rejected"; status: number }
	| { kind: "ambiguous"; reason: "transport" | "unexpected_response" };

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function dispatchIdOccursOnce(message: string, dispatchId: string): boolean {
	// The receipt id is hexadecimal and underscore-delimited, so no regex escaping is needed.
	const exact = new RegExp(`(^|[^A-Za-z0-9_])${dispatchId}(?![A-Za-z0-9_])`, "g");
	return (message.match(exact) ?? []).length === 1;
}

function messageUrl(binding: DevinMessageSenderBinding, configuredOrgId: string): string {
	return `${DEVIN_API}/organizations/${encodeURIComponent(configuredOrgId)}/sessions/${encodeURIComponent(binding.sessionId)}/messages`;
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
	if (!config) return { kind: "refused", reason: "disabled" };
	if (!token) return { kind: "refused", reason: "missing_credential" };
	const parsed = preparedDispatch.safeParse(dispatchInput);
	if (!parsed.success) return { kind: "refused", reason: "invalid_dispatch" };
	const dispatch = parsed.data;
	const binding = config.sessions.find((row) => row.bindingId === dispatch.bindingId);
	if (dispatch.orgId !== config.orgId || !binding)
		return { kind: "refused", reason: "out_of_scope" };
	if (!dispatchIdOccursOnce(dispatch.message, dispatch.dispatchId))
		return { kind: "refused", reason: "invalid_dispatch" };

	let response: Response;
	try {
		response = await fetchImplementation(messageUrl(binding, config.orgId), {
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
	await response.body?.cancel().catch(() => {});
	if (response.status === 200) {
		return { kind: "sent", dispatchId: dispatch.dispatchId };
	}
	if ([400, 401, 403, 404, 409, 410, 422].includes(response.status)) {
		return { kind: "rejected", status: response.status };
	}
	return { kind: "ambiguous", reason: "unexpected_response" };
}

/** Whether an outcome is uncertain enough that reconciliation, never transport retry, is required. */
export function devinMessageSendIsUncertain(outcome: DevinMessageSendOutcome): boolean {
	return outcome.kind === "ambiguous";
}
