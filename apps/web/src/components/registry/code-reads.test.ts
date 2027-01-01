import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CodeRead } from "#/lib/code-reads";
import { CodeReadsView, outcomeText, readerText } from "./code-reads";

const read: CodeRead = {
	id: "one",
	createdAt: Date.UTC(2026, 11, 19, 9),
	reader: "Ada",
	member: true,
	client: "An editor",
	tool: "read_file",
	pullRequest: 7,
	commit: "abcdef0123".repeat(4),
	bytes: 1024,
	outcome: "success",
	refusal: null,
};

function view(props: Partial<Parameters<typeof CodeReadsView>[0]>) {
	return renderToStaticMarkup(
		createElement(CodeReadsView, {
			page: null,
			loading: false,
			failed: false,
			onMore: () => {},
			onRetry: () => {},
			...props,
		}),
	);
}

describe("the MCP reads of a repository", () => {
	it("says it is loading before the first answer, and neither empty nor failed", () => {
		const html = view({ loading: true });
		expect(html).toContain("Loading reads…");
		expect(html).not.toContain("Nobody has read it");
		expect(html).not.toContain("could not be loaded");
	});

	it("says when nobody has read it", () => {
		expect(view({ page: { reads: [], next: null } })).toContain("Nobody has read it over MCP.");
	});

	it("offers a retry after a failure, and keeps the rows already read", () => {
		const html = view({
			page: { reads: [read], next: { createdAt: 1, id: "one" } },
			failed: true,
		});
		expect(html).toContain("The reads could not be loaded.");
		expect(html).toContain("Retry");
		expect(html).toContain("Ada");
		expect(html).not.toContain("Older reads");
	});

	it("shows a row, and offers older reads only where there are some", () => {
		const html = view({ page: { reads: [read], next: null } });
		for (const text of ["Ada", "An editor", "read_file", "#7", "abcdef0", "1.0 kB", "Read"]) {
			expect(html).toContain(text);
		}
		expect(html).not.toContain("Older reads");
		expect(view({ page: { reads: [read], next: { createdAt: 1, id: "one" } } })).toContain(
			"Older reads",
		);
	});

	it("names a reader who left, falls back without an account, and says why it refused", () => {
		expect(readerText({ reader: "Ada", member: false })).toBe("Ada (former member)");
		expect(readerText({ reader: null, member: false })).toBe("A former member");
		expect(outcomeText({ outcome: "refused", refusal: "limit" })).toBe("Refused (limit)");
		expect(outcomeText({ outcome: "error", refusal: null })).toBe("Failed");
	});
});
