import { env } from "cloudflare:workers";
import { db } from "../auth";
import { demoEnabled } from "../demo/mode";
import { noteMail } from "../job-health";
import { legalLinks } from "../legal";
import { limitRecipients } from "../rate-limit";
import { createMailer } from "./mailer";
import { watchMail } from "./watch";

/**
 * Undefined when email is not configured, and on the public demo, whose visitors have made-up
 * addresses and could otherwise send mail from it to anyone they invite.
 */
export const mailer = demoEnabled()
	? undefined
	: limitRecipients(
			watchMail(createMailer(env.EMAIL, env.EMAIL_FROM || undefined, legalLinks()?.notice), (ok) =>
				noteMail(db, ok),
			),
		);
