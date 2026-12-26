import { expect, it } from "vitest";
import { CHAT_SESSION_HEADER, sessionOpening } from "../src/chat-session";
import recordings from "./chat-session.cases.json";
import { CHAT_SESSION_HEADERS } from "./chat-session.corpus";

it("reads a chat socket's session as zod did", () => {
	const answers = CHAT_SESSION_HEADERS.map((value) => {
		const kept = sessionOpening(
			new Request("https://agents.example/chat", { headers: { [CHAT_SESSION_HEADER]: value } }),
		);
		return { kept: kept === null ? null : { keys: Object.keys(kept), ...kept } };
	});
	expect(answers.length).toBe(recordings.length);
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
