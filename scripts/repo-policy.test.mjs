// Checks what a green run cannot show by itself after the move to Bun: Dependabot still reads the
// lockfile, every patch still applies, and no test file drops out of a run by being renamed.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const manifest = JSON.parse(read("package.json"));

test("Dependabot updates bun.lock, and the install keeps the 14 days", () => {
	// With `npm`, Dependabot looks for package-lock.json, finds none and proposes nothing, while
	// every check stays green.
	const ecosystems = [...read(".github/dependabot.yml").matchAll(/package-ecosystem:\s*(\S+)/g)];
	assert.deepEqual(ecosystems.map((m) => m[1]).sort(), ["bun", "github-actions"]);
	assert.match(read("bunfig.toml"), /^minimumReleaseAge = 1209600$/m);
	assert.equal(manifest.packageManager, "bun@1.5.0");
});

test("every patch names the version bun.lock installs", () => {
	// pnpm stopped when a patch's version was not installed. Bun warns, exits 0 and installs the
	// package unpatched, which for the oauth provider drops the consent id from refresh tokens.
	const locked = new Map();
	for (const [, ident] of read("bun.lock").matchAll(
		/^ {4}"[^"]+": \["((?:@[^/"]+\/)?[^@"]+@[^"]+)"/gm,
	)) {
		const at = ident.lastIndexOf("@");
		const name = ident.slice(0, at);
		locked.set(name, new Set([...(locked.get(name) ?? []), ident.slice(at + 1)]));
	}
	const patches = Object.entries(manifest.patchedDependencies ?? {});
	assert.ok(patches.length > 0, "the oauth-provider patch is listed");
	for (const [key, file] of patches) {
		const at = key.lastIndexOf("@");
		const versions = [...(locked.get(key.slice(0, at)) ?? [])];
		assert.deepEqual(
			versions,
			[key.slice(at + 1)],
			`${key} must match bun.lock, which has ${versions}`,
		);
		assert.ok(read(file).startsWith("diff --git"), `${file} is the patch`);
	}
});

const TEST_FILE = /(?:\.test|\.spec|[.-]test)\.[cm]?[jt]sx?$/;

function files(dir) {
	return readdirSync(new URL(dir, root), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && TEST_FILE.test(entry.name))
		.map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll("\\", "/").replace(/\/+/g, "/"))
		.map((path) => path.slice(path.indexOf(dir)))
		.filter((path) => !path.includes("/node_modules/"))
		.sort();
}

// Where each runner finds its files, and how many there were when the repository moved to Bun.
// Lower means a file dropped out; raise the number when you add one.
const RUNS = [
	{ dir: "apps/web/src/", name: /\.test\.ts$/, least: 91 },
	{ dir: "apps/web/scripts/", name: /\.test\.ts$/, least: 4 },
	{ dir: "apps/web/test/", name: /\.test\.ts$/, least: 66 },
	{ dir: "apps/web/e2e/", name: /\.spec\.ts$/, least: 13 },
	{ dir: "apps/web/smoke/", name: /\.spec\.ts$/, least: 2 },
	{ dir: "packages/adapters/test/", name: /\.test\.ts$/, least: 15 },
	{ dir: "packages/cli/test/", name: /\.test\.ts$/, least: 1 },
	{ dir: "packages/github/test/", name: /\.test\.ts$/, least: 8 },
	{ dir: "packages/model/test/", name: /\.test\.ts$/, least: 22 },
	{ dir: "packages/registry/test/", name: /\.test\.ts$/, least: 47 },
	{ dir: "packages/runtime/test/", name: /\.test\.ts$/, least: 50 },
	{ dir: "scripts/review-replay/", name: /\.test\.mjs$/, least: 1 },
];

test("every test file is in a run, so a renamed one fails instead of disappearing", () => {
	for (const { dir, name, least } of RUNS) {
		const found = files(dir);
		for (const path of found) assert.match(path, name, `${path} is outside its runner's pattern`);
		assert.ok(found.length >= least, `${dir} has ${found.length} test files, fewer than ${least}`);
	}
	// The root's node:test files are named in the test script; a missing one fails the run.
	const own = files("scripts/").filter((path) => !path.startsWith("scripts/review-replay/"));
	for (const path of own) assert.ok(manifest.scripts.test.includes(path), `${path} is not run`);
	assert.ok(own.length >= 6, "scripts/ test files");
});
