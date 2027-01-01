import { describe, expect, it } from "vitest";
import { isFromBeforeRelease, mayReload } from "./updated";

describe("a page from before a release", () => {
	it("knows a missing script file in every browser's words, and a removed server function", () => {
		for (const message of [
			"Failed to fetch dynamically imported module: https://x.example/assets/a-1.js",
			"error loading dynamically imported module: https://x.example/assets/a-1.js",
			"Importing a module script failed.",
			"Unable to preload CSS for /assets/a-1.css",
			"Server function info not found for 0123abcd",
		]) {
			expect(isFromBeforeRelease(new Error(message))).toBe(true);
		}
		expect(isFromBeforeRelease(new Error("Workspace not found"))).toBe(false);
	});

	it("reloads itself once for each build, and never without storage", () => {
		const kept = new Map<string, string>();
		const storage = () =>
			({
				getItem: (key: string) => kept.get(key) ?? null,
				setItem: (key: string, value: string) => void kept.set(key, value),
			}) as unknown as Storage;
		expect(mayReload("a", storage)).toBe(true);
		expect(mayReload("a", storage)).toBe(false);
		expect(mayReload("b", storage)).toBe(true);
		expect(
			mayReload("c", () => {
				throw new Error("blocked");
			}),
		).toBe(false);
	});
});
