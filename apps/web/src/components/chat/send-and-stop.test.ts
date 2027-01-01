// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Send and Stop with the keyboard and a screen reader. The chat hook is stood in for: a turn runs
// until `end` is called. What the conversation does with a stop is in the browser tests.

const chat = vi.hoisted(() => ({
	status: "ready",
	messages: [] as object[],
	end: () => {},
	sent: [] as string[],
	stop: vi.fn(),
}));
vi.mock("@cloudflare/ai-chat/react", () => ({
	useAgentChat: () => ({
		...chat,
		sendMessage: ({ text }: { text: string }) => {
			chat.sent.push(text);
			return new Promise<void>((resolve) => {
				chat.end = resolve;
			});
		},
		stop: chat.stop,
		error: undefined,
		clearError: () => {},
		isStreaming: false,
		isRecovering: false,
	}),
}));
vi.mock("agents/react", () => ({
	useAgent: () => ({ addEventListener() {}, removeEventListener() {}, readyState: 1, send() {} }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<object>()),
	getRouteApi: () => ({ useLoaderData: () => undefined }),
}));
vi.mock("#/components/workspace/context", () => ({
	useWorkspace: () => ({ demo: false, userId: "user" }),
}));
vi.mock("./markdown", () => ({ Markdown: () => null, CopyButton: () => null }));

const { ConversationView } = await import("./conversation-view");

let root: Root;
beforeEach(async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	Element.prototype.scrollIntoView ??= () => {};
	chat.sent = [];
	chat.messages = [];
	chat.stop = vi.fn(() => chat.end());
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () =>
		root.render(
			createElement(ConversationView, {
				slug: "acme",
				conversationId: "one",
				agentName: "Reviewer",
				members: null,
				disabled: false,
				onTurnEnd: () => {},
			}),
		),
	);
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.innerHTML = "";
	vi.unstubAllGlobals();
});

const button = () => document.querySelector<HTMLButtonElement>("form button");
const name = () => button()?.getAttribute("aria-label");
const heard = () => document.querySelector('[role="status"]')?.textContent;
const press = () => act(async () => button()?.click());
const moment = () => act(() => new Promise((resolve) => setTimeout(resolve, 520)));
const write = (text: string) =>
	act(async () => {
		const box = document.querySelector("textarea");
		if (!box) throw new Error("No box");
		Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, text);
		box.dispatchEvent(new Event("input", { bubbles: true }));
	});

it("keeps the focus while Send becomes Stop and Send again", async () => {
	await write("Hello");
	const pressed = button();
	pressed?.focus();
	await press();
	expect(chat.sent).toEqual(["Hello"]);
	expect(name()).toBe("Stop");
	expect(document.activeElement).toBe(button());
	expect(button()).toBe(pressed);

	await moment();
	await press();
	expect(chat.stop).toHaveBeenCalledOnce();
	expect(name()).toBe("Send");
	expect(document.activeElement).toBe(pressed);
	expect(button()?.getAttribute("aria-disabled")).toBe("true");
});

it("does not stop what a doubled press has just asked for, nor send after a doubled stop", async () => {
	await write("Hello");
	await press();
	await press();
	expect(name()).toBe("Stop");
	expect(chat.stop).not.toHaveBeenCalled();

	await write("Next");
	await moment();
	await press();
	await press();
	expect(chat.stop).toHaveBeenCalledOnce();
	expect(chat.sent).toEqual(["Hello"]);
	await moment();
	await press();
	expect(chat.sent).toEqual(["Hello", "Next"]);
});

it("sends nothing while there is nothing to send", async () => {
	await press();
	expect(chat.sent).toEqual([]);
	expect(name()).toBe("Send");
});

it("says that a reply comes, and that it came or was stopped", async () => {
	const region = document.querySelector('[role="status"]');
	expect(region?.textContent).toBe("");
	await write("Hello");
	await press();
	expect(heard()).toBe("Reviewer is replying");
	// Ended with nothing written, as when another page stopped it: there is nothing to say.
	await act(async () => chat.end());
	expect(heard()).toBe("");

	await write("And now?");
	await moment();
	await press();
	chat.messages = [{ id: "a", role: "assistant", parts: [{ type: "text", text: "Here." }] }];
	await act(async () => chat.end());
	expect(heard()).toBe("Reviewer replied");
	expect(document.querySelector('[role="status"]')).toBe(region);

	await write("Again");
	await moment();
	await press();
	await moment();
	await press();
	expect(heard()).toBe("Stopped");
});
