import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NOTHING_STARTS } from "#/lib/check-continuation";
import { CheckContinuation } from "./check-continuation";

const settings = {
	enabled: true,
	checks: [{ appId: 15368, name: "<script>alert(1)</script>" }],
	maxTurnsPerPr: 2,
};
const render = (admin: boolean, on: boolean) =>
	renderToStaticMarkup(
		createElement(CheckContinuation, {
			settings,
			revision: "r1",
			on,
			admin,
			onSave: async () => {},
		}),
	);

it("gives an owner or admin named controls, and a member only the state", () => {
	const admin = render(true, false);
	for (const name of ["Name of check 1", "App ID of check 1", "Remove check 1"])
		expect(admin).toContain(`aria-label="${name}"`);
	expect(admin).toContain("Allow it for this repository");
	const member = render(false, false);
	expect(member).not.toMatch(/<(input|form|button)/);
	expect(member).toContain("Allowed, up to 2 turns for each pull request.");
	expect(member).toContain("Owners and admins can change this.");
});

it("says that nothing is started while the deployment's switch is off", () => {
	const text = NOTHING_STARTS.replaceAll("'", "&#x27;");
	for (const admin of [true, false]) {
		expect(render(admin, false)).toContain(text);
		expect(render(admin, true)).not.toContain(text);
	}
});

it("shows a hostile check name as text", () => {
	for (const admin of [true, false]) {
		expect(render(admin, true)).not.toContain("<script>");
		expect(render(admin, true)).toContain("&lt;script&gt;");
	}
});
