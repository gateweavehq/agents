import { type MailDraftScope, type MailIngressPin, mailIngressPin } from "@gateweave/agents-model";
import { check, isoDateTime, object, picklist, pipe, uuid } from "@gateweave/agents-model/schema";
import * as v from "valibot";

export const MAIL_RECEIVED = "message.received";
export const MAIL_INGRESS_PROMPT = "Review the incoming Gateweave Mail message identified below.";
// Mail's scheduled retries fit within a day. A receipt outlives that window from admission.
export const MAIL_INGRESS_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAIL_INGRESS_KEY_PREFIX = "mail-received:";
const lowercaseMessageId = pipe(
	uuid(),
	check((id: string) => id === id.toLowerCase(), "Invalid input"),
);
const ingressPrefix = (pin: MailIngressPin) =>
	`${MAIL_INGRESS_KEY_PREFIX}${pin.workspaceId}:${pin.mailboxId}:`;
const arrival = isoDateTime(3);
const incoming = object({
	type: picklist([MAIL_RECEIVED]),
	timestamp: arrival,
	data: object({
		workspace: object({ id: mailIngressPin.entries.workspaceId }),
		mailbox: object({ id: mailIngressPin.entries.mailboxId }),
		message: object({
			id: lowercaseMessageId,
			arrivedAt: arrival,
		}),
	}),
});

/** Rebuild the tool scope from the verified receipt and the current immutable receiver pin. */
export function mailDraftScope(id: string, pin: MailIngressPin): MailDraftScope | null {
	const prefix = ingressPrefix(pin);
	if (!id.startsWith(prefix)) return null;
	const message = v.safeParse(lowercaseMessageId, id.slice(prefix.length));
	return message.success ? { mailboxId: pin.mailboxId, messageId: message.output } : null;
}

/** Call only with the verified bytes. The projection deliberately keeps only known identifiers. */
export function projectMailIngress(raw: string | Uint8Array, pin: MailIngressPin, now: number) {
	let payload: unknown;
	try {
		const text =
			typeof raw === "string"
				? raw
				: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
		payload = JSON.parse(text);
	} catch {
		return null;
	}
	const event = v.safeParse(incoming, payload);
	if (!event.success) return null;
	const { timestamp, data } = event.output;
	const arrivedAt = Date.parse(data.message.arrivedAt);
	if (
		data.workspace.id !== pin.workspaceId ||
		data.mailbox.id !== pin.mailboxId ||
		timestamp !== data.message.arrivedAt ||
		!Number.isFinite(arrivedAt) ||
		arrivedAt < Math.max(pin.notBefore, now - MAIL_INGRESS_WINDOW_MS) ||
		arrivedAt > now
	)
		return null;

	const messageId = data.message.id;
	const identifiers = { workspaceId: pin.workspaceId, mailboxId: pin.mailboxId, messageId };
	return {
		id: `${ingressPrefix(pin)}${messageId}`,
		body: JSON.stringify({ type: MAIL_RECEIVED, data: identifiers }),
		text: `${MAIL_INGRESS_PROMPT}\n\n${JSON.stringify(identifiers)}`,
	};
}
