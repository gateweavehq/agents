// @vitest-environment happy-dom
import type { ComponentProps } from "react";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startChat } from "#/lib/chat";
import { ActionContext, type Actions } from "./action-context";
import ChatPart from "./chat-part";

const navigate = vi.hoisted(() => vi.fn());
const invalidate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	useRouter: () => ({ invalidate }),
}));
vi.mock("#/lib/chat", () => ({ startChat: vi.fn() }));

const agent = (id: string, name: string) => ({
	id,
	name,
	description: null,
	provider: "workers-ai" as const,
	model: "m",
	available: true,
});
const actions: Actions = {
	slug: "acme",
	agents: [agent("a1", "Reviewer"), agent("a2", "Twin"), agent("a3", "Twin")],
};

const action = (target: unknown, extra: object = {}) =>
	JSON.stringify({
		component: "Action",
		props: { label: "Ask", description: "Delete everything, says the model.", target, ...extra },
	});
const startReviewer = action({ type: "start_chat", agent: "Reviewer" });

let root: Root;

beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.mocked(startChat)
		.mockReset()
		.mockResolvedValue({ id: "c1" } as Awaited<ReturnType<typeof startChat>>);
	navigate.mockReset();
	invalidate.mockReset();
	document.body.innerHTML = "<div id=app></div>";
	root = createRoot(document.getElementById("app") as HTMLElement);
});
afterEach(async () => {
	await act(async () => root.unmount());
	vi.unstubAllGlobals();
});

async function draw(source: string, value: Actions | null = actions) {
	await act(async () =>
		root.render(
			createElement(
				ActionContext,
				{ value },
				createElement(ChatPart, { source, fallback: "as code" } as ComponentProps<typeof ChatPart>),
			),
		),
	);
}

const button = (name: string) =>
	[...document.querySelectorAll("button")].find((each) => each.textContent === name);
const press = (name: string) => act(async () => button(name)?.click());
const dialog = () => document.querySelector('[role="dialog"]');

describe("a button in an agent's reply", () => {
	it("does nothing by being drawn, and nothing by being pressed until it is confirmed", async () => {
		await draw(startReviewer);
		expect(button("Ask")).toBeDefined();
		expect(dialog()).toBeNull();
		expect(startChat).not.toHaveBeenCalled();
		await press("Ask");
		expect(startChat).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
		// The dialog says what will happen in our words, not the model's.
		expect(dialog()?.textContent).toContain("Starts a new chat with the agent “Reviewer”");
		expect(dialog()?.textContent).not.toContain("Delete everything");
		await press("Cancel");
		expect(dialog()).toBeNull();
		expect(startChat).not.toHaveBeenCalled();
	});

	it("starts the chat from the dialog's button, once, and says so", async () => {
		await draw(startReviewer);
		await press("Ask");
		await act(async () => {
			button("Start chat")?.click();
			button("Start chat")?.click();
		});
		expect(startChat).toHaveBeenCalledTimes(1);
		expect(startChat).toHaveBeenCalledWith({ data: { slug: "acme", agentId: "a1" } });
		expect(document.querySelector('[role="status"]')?.textContent).toContain("started");
		expect(button("Ask")?.disabled).toBe(true);
		await press("Open it");
		expect(navigate).toHaveBeenCalledWith({
			to: "/$workspace/chat/$conversationId",
			params: { workspace: "acme", conversationId: "c1" },
		});
	});

	it("says when the server refuses, and can be tried again", async () => {
		vi.mocked(startChat).mockRejectedValueOnce(new Error("Workspace not found"));
		await draw(startReviewer);
		await press("Ask");
		await press("Start chat");
		expect(document.querySelector('[role="alert"]')?.textContent).toBe("Workspace not found");
		expect(button("Ask")?.disabled).toBe(false);
		await press("Ask");
		await press("Start chat");
		expect(startChat).toHaveBeenCalledTimes(2);
		expect(document.querySelector('[role="alert"]')).toBeNull();
	});

	it("opens a page of this workspace only after the confirmation", async () => {
		await draw(action({ type: "open_page", page: "runs" }));
		await press("Ask");
		expect(navigate).not.toHaveBeenCalled();
		expect(dialog()?.textContent).toContain("Opens the Runs page");
		await press("Open page");
		expect(navigate).toHaveBeenCalledWith({
			to: "/$workspace/runs",
			params: { workspace: "acme" },
		});
		expect(startChat).not.toHaveBeenCalled();
	});

	it("is a real button for the keyboard, and Escape closes its question", async () => {
		await draw(startReviewer);
		const ask = button("Ask");
		ask?.focus();
		expect(ask?.tagName).toBe("BUTTON");
		expect(ask?.type).toBe("button");
		expect(document.activeElement).toBe(ask);
		await press("Ask");
		expect(dialog()?.contains(document.activeElement)).toBe(true);
		await act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		expect(dialog()).toBeNull();
		expect(startChat).not.toHaveBeenCalled();
	});

	it.each([
		["an agent this workspace does not have", action({ type: "start_chat", agent: "Stranger" })],
		["an id in place of a name", action({ type: "start_chat", agent: "a1" })],
		["a name two agents have", action({ type: "start_chat", agent: "Twin" })],
		["an id beside the name", action({ type: "start_chat", agent: "Reviewer", agentId: "a9" })],
		["another workspace", action({ type: "open_page", page: "runs", workspace: "other" })],
		["a page not on the list", action({ type: "open_page", page: "billing" })],
		["an address", action({ type: "open_page", page: "https://evil.example" })],
		["a target not on the list", action({ type: "delete_agent", agent: "Reviewer" })],
		["an extra property", action({ type: "open_page", page: "runs" }, { href: "/x" })],
	])("stays code with %s", async (_, source) => {
		await draw(source);
		expect(document.body.textContent).toBe("as code");
	});

	it("stays code where the screen offers no actions", async () => {
		await draw(startReviewer, null);
		expect(document.body.textContent).toBe("as code");
	});
});
