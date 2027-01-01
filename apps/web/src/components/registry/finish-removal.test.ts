import { expect, it } from "vitest";
import { removalWords } from "./finish-removal";

// A removed asset has no page to open, so the words lead to the press on its card.
it("says who still uses a removed asset, or what it still holds", () => {
	expect(removalWords([{ name: "Ada" }], "env-set")).toContain("still used by Ada");
	expect(removalWords([{ name: "Ada" }, { name: "Bo" }], "mcp-server")).toContain("those 2 agents");
	expect(removalWords([], "env-set")).toContain("stored values");
	expect(removalWords([], "mcp-server")).toContain("a sign-in");
	expect(removalWords([], "mcp-server")).not.toContain("Open it");
});
