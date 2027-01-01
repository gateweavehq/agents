import { codeOf, type Mailer } from "./mailer";

/**
 * Refusals of one address, which say nothing about whether email works. `E_RECIPIENT_SUPPRESSED`
 * is not one: Email Service gives it for a suppressed sender too, when nothing goes out at all.
 * When it was only the recipient, the next mail to someone else clears the note.
 */
const ABOUT_THE_RECIPIENT = new Set(["E_DELIVERY_FAILED"]);

/**
 * Notes whether mail goes out, for `/health/jobs`. The pages that send a reset or a confirmation
 * answer the same whether it did, so a refused domain or a spent daily limit shows only there.
 */
export function watchMail(
	mailer: Mailer | undefined,
	note: (ok: boolean) => Promise<void>,
): Mailer | undefined {
	if (!mailer) return undefined;
	const record = (ok: boolean) =>
		note(ok).catch((error: unknown) => console.error("email: its health was not noted", error));
	return {
		async send(email) {
			try {
				await mailer.send(email);
			} catch (error) {
				if (!ABOUT_THE_RECIPIENT.has(codeOf(error))) await record(false);
				throw error;
			}
			await record(true);
		},
	};
}
