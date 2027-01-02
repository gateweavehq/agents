import { expect, it } from "vitest";
import { pagesOf } from "./pages";

it("has the page in the menu only where flows are on", () => {
	const names = (flows: boolean) => pagesOf({ flows }).map(({ label }) => label);
	expect(names(true)).toContain("Flows");
	expect(names(false)).not.toContain("Flows");
	expect(names(false)).toHaveLength(names(true).length - 1);
});
