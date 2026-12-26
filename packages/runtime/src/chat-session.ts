import { minLength, number, object, pipe, string } from "@gateweave/agents-model/schema";
import * as v from "valibot";

/** Where the app's gateway puts the session a chat socket was opened with. */
export const CHAT_SESSION_HEADER = "x-gateweave-chat-session";

const chatSession = object({
	id: pipe(string(), minLength(1)),
	userId: pipe(string(), minLength(1)),
	expiresAt: number(),
});

export type ChatSession = v.InferOutput<typeof chatSession>;

/** The session the gateway checked when it let this socket through; null without one. */
export function sessionOpening(request: Request): ChatSession | null {
	const value = request.headers.get(CHAT_SESSION_HEADER);
	if (!value) return null;
	try {
		const parsed = v.safeParse(chatSession, JSON.parse(value));
		return parsed.success ? parsed.output : null;
	} catch {
		return null;
	}
}
