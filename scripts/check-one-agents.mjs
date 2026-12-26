// `agents` and the chat agent built on it must resolve once. A second copy does not always show as a
// type error: it can go into the Worker with module state of its own. Two things make one: two
// versions in the lock, or one version installed twice because its peers differ (the isolated
// layout keeps a copy for each set of peers, named `name@version+hash` in node_modules/.bun). Every
// package with `agents` depends on its peers to prevent that; see "One copy of agents" in
// docs/bun.md. `node scripts/check-one-agents.mjs [lockfile] [node_modules]`
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SINGLE = ["agents", "@cloudflare/ai-chat"];
const file = process.argv[2] ?? "bun.lock";
const modules = process.argv[3] ?? "node_modules";

// bun.lock is JSONC; Bun reads it the way it writes it.
const packages = JSON.parse(
	execFileSync(
		"bun",
		[
			"-e",
			"console.log(JSON.stringify(Bun.JSONC.parse(await Bun.file(process.argv[1]).text()).packages))",
			file,
		],
		{ encoding: "utf8", windowsHide: true },
	),
);

const store = join(modules, ".bun");
const installed = existsSync(store) ? readdirSync(store) : null;

const problems = SINGLE.flatMap((name) => {
	const versions = new Set(
		Object.values(packages)
			.map((entry) => entry[0])
			.filter((ident) => ident.slice(0, ident.lastIndexOf("@")) === name),
	);
	const found = [];
	if (versions.size > 1)
		found.push(`${name} has ${versions.size} versions: ${[...versions].join(", ")}`);
	if (installed) {
		const prefix = `${name.replace("/", "+")}@`;
		const copies = installed.filter((dir) => dir.startsWith(prefix));
		if (copies.length > 1)
			found.push(
				`${name} is installed ${copies.length} times, for different peers: ${copies.join(", ")}`,
			);
	}
	return found;
});

if (problems.length > 0) {
	for (const problem of problems) console.error(problem);
	console.error(
		"Give those packages one version in the catalog under workspaces in package.json, and make every package with agents depend on them.",
	);
	process.exit(1);
}
console.log(`One copy each of ${SINGLE.join(" and ")}.`);
