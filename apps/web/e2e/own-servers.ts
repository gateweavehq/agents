// Gives every Playwright worker a server and a database of its own. Tests that share one server
// also share what it counts (sign-ups a minute, answers a form takes), its one thread and its one
// database file, and then the number of workers has to be guessed low enough for all three.
//
// One build serves them all: each server gets a copy of it, because a preview reads its secrets and
// its address from files beside the built Worker. `playwright.config.ts` asks how many there are and
// where a worker finds its own; `server.mjs` starts them. Nothing in this file knows which product
// it is in, so the products can share it (see shared-parts.json).
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The most servers this starts by itself. */
const MOST = 8;
/** What a worker's browser, its preview server and its Worker take together, generously. */
const MEMORY_EACH = 1.25 * 1024 ** 3;
/**
 * Between one server's port and the next. The products' ports and their second checkouts' differ in
 * the last two digits, so steps of a hundred keep every one of them clear of every other.
 */
const PORT_STEP = 100;

/** What the servers print once all of them answer. */
export const READY = /Every test server answers\./;

/**
 * How many workers, and so servers, this machine takes: one for each core that it has the memory
 * for. `variable` names the environment variable that overrides it. The answer is kept there, since
 * Playwright loads its config again in every worker, when less memory is free.
 */
export function workerCount(variable: string): number {
	const asked = process.env[variable];
	const count = asked
		? Number(asked)
		: Math.max(
				1,
				Math.min(MOST, availableParallelism(), Math.floor(process.availableMemory() / MEMORY_EACH)),
			);
	if (!Number.isInteger(count) || count < 1)
		throw new Error(`${variable} is "${asked}", not a number of workers.`);
	process.env[variable] = String(count);
	return count;
}

/** The worker this runs in, from 0. Playwright gives one that replaces another the same number. */
export function workerIndex(count: number): number {
	const index = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
	if (index >= count)
		throw new Error(`Worker ${index + 1} has no server: ${count} were started for this run.`);
	return index;
}

export function serverPort(basePort: number, index: number): number {
	return basePort + index * PORT_STEP;
}

/** Where a server keeps its data. */
export function stateFolder(root: string, port: number): string {
	return resolve(root, ".wrangler", "e2e", String(port), "state");
}

/**
 * Makes an empty database with every migration in it. `wrangler d1 migrations apply` starts the
 * database again for each of them, so they go in as one file. What is missing for it is Wrangler's
 * own list of what it applied, which nothing asks for in a database that lasts one run.
 */
function migrate(root: string, state: string): void {
	const server = resolve(root, "dist/server");
	const built: BuiltConfig = JSON.parse(readFileSync(resolve(server, "wrangler.json"), "utf8"));
	const database = built.d1_databases?.[0];
	if (!database) throw new Error("The build has no D1 database.");
	const folder = resolve(server, database.migrations_dir);
	const migrations = readdirSync(folder).filter((name) => name.endsWith(".sql"));
	mkdirSync(state, { recursive: true });
	const file = resolve(state, "migrations.sql");
	writeFileSync(
		file,
		migrations
			.sort()
			.map((name) => readFileSync(resolve(folder, name), "utf8"))
			.join("\n"),
	);
	// With this Node, not through a shell: Playwright stops the servers by killing this process, and
	// a shell in between would leave the tool running.
	const run = spawnSync(
		process.execPath,
		[
			resolve(root, "node_modules/wrangler/bin/wrangler.js"),
			...["d1", "execute", database.binding, "--local", "--persist-to", state, "--file", file],
		],
		{ cwd: root, encoding: "utf8" },
	);
	if (run.status !== 0) throw new Error(`The migrations failed:\n${run.stdout}\n${run.stderr}`);
}

function taken(port: number): Promise<boolean> {
	return new Promise((done) => {
		const socket = connect(port, "localhost");
		socket.once("connect", () => {
			socket.destroy();
			done(true);
		});
		socket.once("error", () => done(false));
	});
}

/** What is read or changed here of the built `wrangler.json`. The rest of it stays as it is. */
export interface BuiltConfig {
	vars?: Record<string, unknown>;
	secrets?: { required: string[] };
	d1_databases?: { binding: string; migrations_dir: string }[];
}

export interface Servers {
	/** The app's folder. */
	root: string;
	count: number;
	basePort: number;
	/** What a server listens on, when `localhost` is not enough. */
	host?: string;
	/** The lines of a server's `.dev.vars`, and what it changes in its copy of the built config. */
	settings: (port: number) => { secrets: string[]; config: (built: BuiltConfig) => void };
}

/** Starts `count` previews of the one build in `dist`, and stays until it is stopped. */
export async function startServers({
	root,
	count,
	basePort,
	host = "localhost",
	settings,
}: Servers): Promise<void> {
	const ports = Array.from({ length: count }, (_, index) => serverPort(basePort, index));
	for (const port of ports)
		if (await taken(port)) throw new Error(`Port ${port} is taken, and a test server needs it.`);

	// Every run begins empty. The migrations run once, for the first server, and the others start
	// from a copy of its database.
	for (const port of ports)
		rmSync(resolve(root, ".wrangler", "e2e", String(port)), { recursive: true, force: true });
	const first = stateFolder(root, basePort);
	migrate(root, first);
	for (const port of ports.slice(1)) cpSync(first, stateFolder(root, port), { recursive: true });

	const servers = ports.map((port) => {
		const own = resolve(root, ".wrangler", "e2e", String(port));
		cpSync(resolve(root, "dist"), resolve(own, "dist"), { recursive: true });
		const { secrets, config } = settings(port);
		writeFileSync(resolve(own, "dist/server/.dev.vars"), `${secrets.join("\n")}\n`);
		const builtConfig = resolve(own, "dist/server/wrangler.json");
		const built = JSON.parse(readFileSync(builtConfig, "utf8")) as BuiltConfig;
		config(built);
		writeFileSync(builtConfig, JSON.stringify(built));
		// Where a preview looks for the Worker it serves. The path is from this file's folder.
		mkdirSync(resolve(own, ".wrangler/deploy"), { recursive: true });
		writeFileSync(
			resolve(own, ".wrangler/deploy/config.json"),
			JSON.stringify({ configPath: "../../dist/server/wrangler.json", auxiliaryWorkers: [] }),
		);
		return spawn(
			process.execPath,
			[fileURLToPath(import.meta.url), own, stateFolder(root, port), String(port), host],
			{ cwd: root, stdio: ["pipe", "inherit", "inherit"] },
		);
	});

	const stop = (code: number) => {
		for (const server of servers) server.kill();
		process.exit(code);
	};
	for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));
	whenParentEnds(() => stop(0));
	// One that ends early would fail every test of its worker, each after its own wait.
	for (const server of servers) server.on("exit", (code) => stop(code || 1));

	await Promise.all(
		ports.map(async (port) => {
			while (!(await answers(port))) await new Promise((done) => setTimeout(done, 100));
		}),
	);
	console.log("Every test server answers.");
}

async function answers(port: number): Promise<boolean> {
	try {
		const response = await fetch(`http://localhost:${port}/`, { redirect: "manual" });
		await response.arrayBuffer();
		return response.status < 500;
	} catch {
		return false;
	}
}

/**
 * Playwright kills this process when it is done. When Playwright itself is killed nobody does, but
 * the pipe it holds to this process closes. The same goes for this process and its servers.
 */
function whenParentEnds(stop: () => void): void {
	if (process.stdin.isTTY) return;
	process.stdin.on("end", stop).on("error", stop).resume();
}

// One server, in a process of its own. It is what `vite preview` does with the app's own config,
// less the plugins that only a build needs and that look for the app's source beside the copy.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [own = "", state = "", port, host] = process.argv.slice(2);
	// Loaded here alone: every Playwright worker reads this file, and has no use for a bundler.
	const { preview } = await import("vite");
	const { cloudflare } = await import("@cloudflare/vite-plugin");
	await preview({
		configFile: false,
		root: own,
		// Servers that start together would all pick the same port for a debugger.
		plugins: [cloudflare({ persistState: { path: state }, inspectorPort: false })],
		preview: { port: Number(port), strictPort: true, host },
	});
	// Only now: on Windows, the Worker's runtime never starts from a process that reads its input.
	whenParentEnds(() => process.exit());
}
