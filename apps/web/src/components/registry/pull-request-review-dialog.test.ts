import {
	type ModelProvider,
	REVIEW_GATE,
	type ReviewGatePass,
	reviewGateLine,
	type SandboxOffer,
} from "@gateweave/agents-model";
import { createElement, type PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PullRequestReviewDialog } from "./pull-request-review-dialog";

vi.mock("#/components/workspace/context", () => ({
	useWorkspace: () => ({ slug: "workspace" }),
}));
vi.mock("#/lib/registry", () => ({}));
vi.mock("#/lib/pull-request-review", () => ({}));
vi.mock("./track-connect-step", () => ({ providersOf: () => ["anthropic"] }));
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

const recorded = REVIEW_GATE.passed;
if (!recorded) throw new Error("The gate has no passed run.");
const gate: ReviewGatePass = recorded;

function render(sandboxOffer: SandboxOffer) {
	const available: ModelProvider[] = ["anthropic"];
	return renderToStaticMarkup(
		createElement(PullRequestReviewDialog, {
			available,
			sandboxOffer,
			gate,
			onClose: () => {},
		}),
	);
}

describe("PullRequestReviewDialog", () => {
	for (const offer of ["offered", "none", "by-invitation"] as const) {
		it(`shows the gate, the second-reader wording and who pays when sandboxes are ${offer}`, () => {
			const html = render(offer).replaceAll("&#x27;", "'");
			expect(html).toContain(reviewGateLine(gate));
			expect(html).toContain("a second reader, never the approval");
			expect(html).toContain("sandbox minutes");
			expect(html).toContain("by this server for Workers AI");
		});
	}
});
