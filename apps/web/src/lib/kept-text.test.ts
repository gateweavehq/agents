// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import { clearKeptText, keepText, keptKey, readKept } from "./kept-text";

beforeEach(() => sessionStorage.clear());

it("keeps a person's text in the tab, drops it once sent and all of it at sign-out", () => {
	const mine = keptKey("me", "chat:one");
	keepText(mine, "half a message");
	expect(readKept(mine)).toBe("half a message");
	expect(readKept(keptKey("somebody-else", "chat:one"))).toBe("");

	keepText(mine, "");
	expect(readKept(mine)).toBe("");

	keepText(mine, "another");
	sessionStorage.setItem("unrelated", "stays");
	clearKeptText();
	expect(readKept(mine)).toBe("");
	expect(sessionStorage.getItem("unrelated")).toBe("stays");
});
