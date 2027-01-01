import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CheckStartNote } from "./check-start";

const render = (checks: string[]) =>
	renderToStaticMarkup(
		createElement(CheckStartNote, { start: { repository: "acme/site", number: 7, checks } }),
	);

it("says that a failed check started the run, which one, and where", () => {
	const html = render(["test", "lint"]);
	expect(html).toContain("Started by a failed check");
	expect(html).toContain("test, lint");
	expect(html).toContain('href="https://github.com/acme/site/pull/7"');
});

it("shows a hostile check name as text", () => {
	const html = render(['<img src=x onerror="alert(1)">', '<a href="https://evil.test">x</a>']);
	expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
	expect(html).not.toContain("<img");
	expect(html.match(/<a /g)).toHaveLength(1);
});
