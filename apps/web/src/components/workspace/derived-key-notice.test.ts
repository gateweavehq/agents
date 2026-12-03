import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DerivedKeyNotice } from "./derived-key-notice";

describe("Models settings derived-key notice", () => {
	it("explains the action when values still use the derived key", () => {
		const html = renderToStaticMarkup(createElement(DerivedKeyNotice, { hasDerivedValues: true }));
		expect(html).toContain("BETTER_AUTH_SECRET");
		expect(html).toContain("makes them unreadable");
		expect(html).toContain("until this notice disappears");
		expect(html).not.toContain("derived: 1");
	});

	it("is absent after the workspace has no derived values", () => {
		expect(renderToStaticMarkup(createElement(DerivedKeyNotice, { hasDerivedValues: false }))).toBe(
			"",
		);
	});
});
