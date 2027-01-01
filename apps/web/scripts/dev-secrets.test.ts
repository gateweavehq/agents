import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { devSecrets, OPTIONAL_SECRETS } from "./dev-secrets";

// A setting missing from the list works once deployed and silently does nothing in `bun run dev`.
it("lets local dev load every optional setting the Worker reads", () => {
	const declared = readFileSync(new URL("../src/server/env.d.ts", import.meta.url), "utf8");
	const optional = [...declared.matchAll(/^\s+([A-Z][A-Z0-9_]+)\?:/gm)].map((match) => match[1]);
	expect(optional).toContain("SECRETS_KEY");
	expect(new Set(OPTIONAL_SECRETS)).toEqual(new Set(optional));
});

it("adds only the optional settings that .dev.vars sets", () => {
	expect(devSecrets(["BETTER_AUTH_SECRET"], new Set(["SECRETS_KEY", "SOMETHING_ELSE"]))).toEqual([
		"BETTER_AUTH_SECRET",
		"SECRETS_KEY",
	]);
});

it("keeps the self-hosted settings table and example aligned with the declared names", async () => {
	const { fileURLToPath } = await import("node:url");
	const { unstable_readConfig } = await import("wrangler");
	const root = new URL("../../../", import.meta.url);
	const declared = readFileSync(new URL("../src/server/env.d.ts", import.meta.url), "utf8");
	const configPath = fileURLToPath(new URL("wrangler.jsonc", root));
	const required = new Set();
	for (const env of [undefined, "cloud", "staging", "demo"]) {
		const config = unstable_readConfig(
			{ config: configPath, ...(env ? { env } : {}) },
			{ hideWarnings: true },
		);
		for (const name of config.secrets?.required ?? []) required.add(name);
	}
	const names = new Set([
		...Array.from(declared.matchAll(/^\s+([A-Z][A-Z0-9_]+)\??:\s*\S[^;]*;/gm), (match) => match[1]),
		...required,
	]);
	// Tests-only settings, never set in a deployment: the harness marker and the quota tests'
	// pinned clock, both honored only with the harness.
	for (const managed of [
		"AGENTS_TEST_HARNESS",
		"EXTERNAL_MCP_RATE_LIMIT_NOW",
		"AUTH_RATE_LIMIT_NOW",
	])
		expect(names.delete(managed)).toBe(true);

	const example = readFileSync(new URL(".dev.vars.example", root), "utf8");
	const guide = readFileSync(new URL("docs/self-hosting.md", root), "utf8");
	const settings = guide.split(/^## Settings\s*$/m)[1]?.split(/^#{2,3} /m, 1)[0];
	const table = settings?.match(/^\|\s*Name\s*\|[^\r\n]*\r?\n(?:^\|[^\r\n]*(?:\r?\n|$))+/m)?.[0];
	expect(table, "Self-hosting settings table").toBeDefined();
	const exampleNames = new Set(
		Array.from(example.matchAll(/^\s*(?:#\s*)?([A-Z][A-Z0-9_]+)\s*=/gm), (match) => match[1]),
	);
	const documentedNames = new Set(
		Array.from((table ?? "").matchAll(/^\|\s*`([A-Z][A-Z0-9_]+)`\s*\|/gm), (match) => match[1]),
	);
	expect.soft(exampleNames, ".dev.vars.example").toEqual(names);
	expect(documentedNames, "Self-hosting settings table").toEqual(names);
});

// A setting the code reads but nobody declares cannot be turned on: no table row, no example line.
it("declares every AGENTS_ setting the code reads", async () => {
	const { readdirSync } = await import("node:fs");
	const root = new URL("../../../", import.meta.url);
	const declared = readFileSync(new URL("../src/server/env.d.ts", import.meta.url), "utf8");
	const read = new Set<string>();
	const walk = (dir: URL) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
			const next = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, dir);
			if (entry.isDirectory()) walk(next);
			else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
				for (const match of readFileSync(next, "utf8").matchAll(/\benv\.(AGENTS_[A-Z0-9_]+)/g))
					read.add(match[1] as string);
			}
		}
	};
	for (const dir of ["packages/registry/src/", "packages/runtime/src/", "apps/web/src/"])
		walk(new URL(dir, root));
	expect(read.size).toBeGreaterThan(0);
	const missing = [...read].filter((name) => !new RegExp(`^\\s+${name}\\??:`, "m").test(declared));
	expect(missing).toEqual([]);
});
