// A test file that no workflow runs is never run, and nobody notices. This one follows each command
// of the workflows through the package scripts to the test runners, asks each runner which files it
// would run, and names the test files in git that are in none of those lists.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, matchesGlob, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));

// The same names scripts/repo-policy.test.mjs takes for tests, `-test` ones included.
const TEST_FILE = /(?:\.test|\.spec|[.-]test)\.[cm]?[jt]sx?$/;

/** What a bare `node --test` takes below its folder (Node 24, types stripped): no `.spec` files. */
const NODE_DEFAULT = ["*.test", "*-test", "*_test", "test-*", "test"]
	.map((name) => `**/${name}.{js,cjs,mjs,ts,cts,mts}`)
	.concat("**/test/**/*.{js,cjs,mjs,ts,cts,mts}");

/** Test files that are left out on purpose, each with its reason: `"path/to/a.test.ts": "why"`. */
const LEFT_OUT = {};

/** The commands of a workflow's steps, each with the folder its step runs in. */
export function stepsOf(workflow) {
	const steps = [];
	// A step, or anything else that starts a list item: only those with `run:` matter.
	for (const item of workflow.split(/^(?=\s*- )/m)) {
		const lines = item.split("\n");
		const folder = /^\s*(?:- )?working-directory:\s*(\S+)/m.exec(item)?.[1] ?? ".";
		for (let index = 0; index < lines.length; index++) {
			const run = /^(\s*(?:- )?)run:\s*(.*)$/.exec(lines[index]);
			if (!run) continue;
			if (!/^[|>]/.test(run[2])) {
				steps.push({ command: run[2], folder });
				continue;
			}
			const block = [];
			while (index + 1 < lines.length) {
				const next = lines[index + 1];
				if (next.trim() && next.search(/\S/) <= run[1].length) break;
				block.push(next.trim());
				index++;
			}
			steps.push({ command: block.join(run[2].startsWith(">") ? " " : "\n"), folder });
		}
	}
	return steps;
}

/**
 * The test runner calls behind the steps. `packages` maps a folder ("." for the root) to its
 * package.json; `bun run` is followed into their scripts.
 */
export function runnerCalls(steps, packages) {
	const calls = new Map();
	const seen = new Set();
	function follow(command, folder) {
		for (const part of command.split(/\n|&&|\|\||;/)) {
			const words = part
				.trim()
				.split(/\s+/)
				.map((word) => word.replace(/^["']|["']$/g, ""));
			while (/^\w+=|^timeout$|^\d+$/.test(words[0])) words.shift();
			start(words, folder);
		}
	}
	function script(name, folder) {
		const command = packages[folder]?.scripts?.[name];
		if (command === undefined) return false;
		if (!seen.has(`${folder} ${name}`)) {
			seen.add(`${folder} ${name}`);
			follow(command, folder);
		}
		return true;
	}
	function start(words, folder) {
		const [first, ...rest] = words;
		if (first === "bun" && rest[0] === "run") {
			const args = rest.slice(1);
			let target = folder;
			let every = false;
			while (args[0]?.startsWith("--")) {
				const option = args.shift();
				if (option === "--cwd") target = join(folder, args.shift());
				if (option === "--workspaces") every = true;
			}
			if (every) {
				for (const each of Object.keys(packages)) if (each !== ".") script(args[0], each);
			} else if (!script(args[0], target)) start(args, target);
			return;
		}
		if (first === "bunx" || first === "npx") return start(rest, folder);
		let call;
		if (first === "vitest") {
			call = { runner: "vitest", args: rest.filter((word) => word !== "run") };
		} else if (first === "playwright" && rest[0] === "test") {
			call = { runner: "playwright", args: rest.slice(1) };
		} else if (first === "node" && rest.includes("--test")) {
			call = { runner: "node", args: rest.filter((word) => !word.startsWith("-")) };
		} else if (first === "bun" && rest[0] === "test") {
			call = { runner: "bun", args: rest.slice(1).filter((word) => !word.startsWith("-")) };
		} else return;
		calls.set(JSON.stringify([folder, call]), { ...call, folder });
	}
	for (const step of steps) follow(step.command, step.folder);
	return [...calls.values()];
}

function ask(runner, folder, args) {
	let at = join(root, folder);
	while (!existsSync(join(at, "node_modules/.bin", runner))) {
		assert.notEqual(at, root, `${runner} is not installed for ${folder}: run bun install`);
		at = dirname(at);
	}
	return JSON.parse(
		execFileSync(join(at, "node_modules/.bin", runner), args, {
			cwd: join(root, folder),
			encoding: "utf8",
			// The smoke config refuses to load without an address; listing opens nothing.
			env: { AGENTS_SMOKE_URL: "http://localhost", ...process.env },
			maxBuffer: 32 * 1024 * 1024,
		}),
	);
}

/** Which of `files` (paths from the root) a runner call starts. */
export function startedBy(call, files) {
	const inFolder = files.filter(
		(file) => call.folder === "." || file.startsWith(`${call.folder}/`),
	);
	const local = (file) => relative(call.folder, file);
	if (call.runner === "node") {
		// Without names, `node --test` takes what its own default patterns name below its folder.
		const globs = call.args.length ? call.args : NODE_DEFAULT;
		return inFolder.filter((file) => globs.some((glob) => matchesGlob(local(file), glob)));
	}
	if (call.runner === "bun") {
		if (!call.args.length) return inFolder;
		// A word is part of a path, and `./test/a.test.ts` names the same file as `test/a.test.ts`.
		const words = call.args.map((word) => word.replace(/^\.\//, ""));
		return inFolder.filter((file) => words.some((word) => local(file).includes(word)));
	}
	if (call.runner === "vitest") {
		const list = ask("vitest", call.folder, ["list", "--filesOnly", "--json", ...call.args]);
		return list.map((entry) => relative(root, entry.file));
	}
	const report = ask("playwright", call.folder, [
		"test",
		"--list",
		"--reporter=json",
		...call.args,
	]);
	return report.suites.map((suite) => relative(root, join(report.config.rootDir, suite.file)));
}

export function notRun(files, started, leftOut) {
	const run = new Set(started);
	return files.filter((file) => !run.has(file) && !Object.hasOwn(leftOut, file));
}

test("every test file is run by a workflow", () => {
	const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n");
	const files = tracked.filter((file) => TEST_FILE.test(file));
	assert.ok(files.length > 50, "the list of test files could not be read");

	const packages = Object.fromEntries(
		tracked
			.filter((file) => file === "package.json" || file.endsWith("/package.json"))
			.map((file) => [dirname(file), JSON.parse(readFileSync(join(root, file), "utf8"))]),
	);
	const workflows = join(root, ".github/workflows");
	const steps = readdirSync(workflows).flatMap((name) =>
		stepsOf(readFileSync(join(workflows, name), "utf8")),
	);
	const started = runnerCalls(steps, packages).flatMap((call) => startedBy(call, files));

	assert.deepEqual(
		notRun(files, started, LEFT_OUT),
		[],
		"no workflow runs these: add them to a runner's list, or to LEFT_OUT with a reason",
	);
	for (const file of Object.keys(LEFT_OUT)) {
		assert.ok(files.includes(file), `LEFT_OUT names ${file}, which is not there`);
	}
});

test("a file that nothing runs is found", () => {
	const packages = {
		".": {
			scripts: {
				test: "bun run --workspaces --if-present test && node --test scripts/a.test.mjs",
			},
		},
		"packages/x": { scripts: { test: "bun test src" } },
		"packages/y": { scripts: {} },
	};
	const workflow = [
		"    steps:",
		"      - name: Test",
		"        run: |",
		"          # bun run --cwd packages/y test",
		"          timeout 60 bun run test",
		"",
	].join("\n");
	const files = [
		"scripts/a.test.mjs",
		"scripts/forgotten.test.mjs",
		"packages/x/src/b.test.ts",
		"packages/y/src/forgotten.test.ts",
	];
	const calls = runnerCalls(stepsOf(workflow), packages);
	const started = calls.flatMap((call) => startedBy(call, files));
	assert.deepEqual(notRun(files, started, {}), [
		"scripts/forgotten.test.mjs",
		"packages/y/src/forgotten.test.ts",
	]);
});

test("a -test file counts, a bare node --test skips .spec files, and bun takes ./ paths", () => {
	const packages = {
		"tools/replay": { scripts: { test: "node --test" } },
		"packages/z": { scripts: { test: "bun test ./src/a.test.ts" } },
	};
	const workflow = [
		"    steps:",
		"      - run: bun run --cwd tools/replay test",
		"      - run: bun run --cwd packages/z test",
		"",
	].join("\n");
	const files = [
		"tools/replay/good.test.mjs",
		"tools/replay/forgotten.spec.mjs",
		"tools/example-test.ts",
		"packages/z/src/a.test.ts",
	].filter((file) => TEST_FILE.test(file));
	assert.ok(files.includes("tools/example-test.ts"), "a -test file is a test file");
	const calls = runnerCalls(stepsOf(workflow), packages);
	const started = calls.flatMap((call) => startedBy(call, files));
	assert.deepEqual(notRun(files, started, {}), [
		"tools/replay/forgotten.spec.mjs",
		"tools/example-test.ts",
	]);
});
