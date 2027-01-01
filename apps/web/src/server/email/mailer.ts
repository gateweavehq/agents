import { email as emailAddress } from "@gateweave/agents-model/schema";
import * as v from "valibot";

/** One message to one person. Both bodies are sent: some mail clients show only text. */
export interface Email {
	to: string;
	subject: string;
	text: string;
	html: string;
	/**
	 * About the recipient's own account, or spending they answer for. These have an allowance of
	 * their own, and one over it fails, so that whoever claimed it gives the claim back.
	 */
	notice?: boolean;
	/**
	 * A new password asked for, which anyone can ask for an address. It has an allowance of its own,
	 * so that asking again and again never uses up the one for confirmations and invitations, and
	 * the other way round (SEC-141).
	 */
	reset?: boolean;
	/** The same message with the way to whoever runs the server, for a deployment that names one. */
	reachedAt?: (notice: string) => Pick<Email, "subject" | "text" | "html">;
}

export interface Mailer {
	send(email: Email): Promise<void>;
}

const address = emailAddress();

/**
 * Reads a sender written as `Name <address>` or as a bare address. Undefined when it is neither,
 * so a typo turns email off instead of failing every send.
 */
export function parseSender(value: string): string | EmailAddress | undefined {
	const named = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(value);
	const email = (named ? named[2] : value)?.trim() ?? "";
	if (!v.is(address, email)) return undefined;
	const name = named?.[1]?.replace(/^"|"$/g, "").trim();
	return name ? { name, email } : email;
}

/**
 * Sends through a Cloudflare Email Service binding. `notice` is the address of the deployment's
 * legal notice, if it has one, which names whoever runs it. Email is optional for self-hosters, so
 * without a binding or a sender this returns undefined and Agents runs with email off.
 */
export function createMailer(
	binding: SendEmail | undefined,
	from: string | undefined,
	notice?: string,
): Mailer | undefined {
	if (!binding || !from) return undefined;
	const sender = parseSender(from);
	if (!sender) {
		console.error("email: EMAIL_FROM is not an email address, so email is off");
		return undefined;
	}
	return {
		async send(email) {
			const { to } = email;
			const { subject, text, html } = (notice && email.reachedAt?.(notice)) || email;
			try {
				await binding.send({ from: sender, to, subject, text, html });
			} catch (error) {
				// Many sends run in the background, where nothing else says why. Only the code,
				// since Workers Logs keeps this and a message can hold the address.
				console.error("email: a message was not sent", { code: codeOf(error) });
				throw error;
			}
		},
	};
}

/** What Email Service says went wrong, such as `E_RECIPIENT_SUPPRESSED`. */
export function codeOf(error: unknown): string {
	const code = error instanceof Error && "code" in error ? error.code : undefined;
	return typeof code === "string" ? code : "unknown";
}
