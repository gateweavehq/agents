import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown";
import fixtures from "./markdown-render.fixtures.json" with { type: "json" };

// The renderer replaced react-markdown 10 with remark-gfm 4 (AGT-391). Each fixture's markup was
// recorded from the reply view on react-markdown on the day of the change, and the new renderer
// must give exactly the same: the same elements, attributes and line breaks. The texts cover what
// a model writes (code, tables, task lists, bare addresses) and what it must not get through
// (HTML, images that would load, javascript:, mailto: and data: links), plus footnotes and
// references. Before the switch the same comparison ran on 6,158 texts with no difference: these,
// the Markdown files of six of our repositories and 6,000 generated snippets.

describe("renderMarkdown", () => {
	it.each(fixtures.map((fixture, index) => [index, fixture] as const))(
		"gives react-markdown's markup for fixture %i",
		(_index, { source, html }) => {
			expect(renderToStaticMarkup(createElement(Markdown, null, source))).toBe(html);
		},
	);
});
