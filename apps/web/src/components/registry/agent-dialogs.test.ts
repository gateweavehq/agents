import { createElement, type PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentDialog } from "./agent-dialogs";

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-router")>();
	const { createElement: element } = await import("react");
	return {
		...actual,
		Link: ({ to, children }: PropsWithChildren<{ to: string }>) =>
			element("a", { href: to }, children),
	};
});
vi.mock("#/components/workspace/context", () => ({
	useWorkspace: () => ({ slug: "workspace", userId: "user" }),
}));
vi.mock("#/lib/registry", () => ({}));
vi.mock("#/components/ui/dialog", () => {
	const Part = ({ children }: PropsWithChildren) => createElement("div", null, children);
	return {
		Dialog: Part,
		DialogContent: Part,
		DialogDescription: Part,
		DialogFooter: Part,
		DialogHeader: Part,
		DialogTitle: Part,
	};
});

// The quickstart's first agent leaves Instructions at None. With an empty library the dialog said
// to write instructions "first", as if they were required, and did not say where (AGT-365).
describe("AgentDialog with an empty library", () => {
	it("says instructions are optional and links the library", () => {
		const html = renderToStaticMarkup(
			createElement(AgentDialog, {
				library: [],
				available: ["workers-ai"],
				sandboxOffer: "none",
				onSave: async () => {},
				onClose: () => {},
			}),
		);
		expect(html).toContain("Optional: an agent runs without them.");
		expect(html).toContain("reads its instructions, if it has any, from the library.");
		expect(html).toContain('<a href="/$workspace/library">Library</a>');
		expect(html).toMatch(/<option value=""[^>]*>None<\/option>/);
	});
});
