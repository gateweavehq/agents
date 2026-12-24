// The two model families the gate can use, and how each one's command line is run. A reviewer and
// a judge of one family would grade their own habits, so the families are fixed here and the
// script refuses to pair them.
//
// The reviewer runs in a boundary of its own (`reviewerLaunch`): an environment that holds only an
// allowlist, a home folder that holds only the engine's login, the engine's own confinement of file
// reads to the replay checkout, and no tool that reaches the network. The judge sees the answers
// anyway and runs as the user does.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { envGet, resolveExecutable, runCommand } from "./launcher.mjs";
import { readClaudeReply, readCodexUsage } from "./usage.mjs";

export { runCommand };

const ENGINES = {
	codex: { family: "openai" },
	openai: { family: "openai", runs: "codex" },
	claude: { family: "anthropic" },
	anthropic: { family: "anthropic", runs: "claude" },
};

// A model name goes onto a command line, and through cmd.exe for a .cmd shim.
const MODEL = /^[\w.:/@+-]+(\[\w+\])?$/;

/** `codex:gpt-x` is an engine and a model. The engine fixes the family. */
export function parseEngine(spec, flag) {
	const match = /^([a-z]+):(\S+)$/.exec(spec ?? "");
	// Own names only: `constructor` is on every object.
	const known = match && Object.hasOwn(ENGINES, match[1]) ? ENGINES[match[1]] : undefined;
	if (!match || !known || !MODEL.test(match[2] ?? "")) {
		throw new Error(`${flag} must be <codex|openai|claude|anthropic>:<model>, got "${spec ?? ""}"`);
	}
	return {
		spec,
		engine: known.runs ?? match[1],
		model: match[2],
		family: known.family,
	};
}

export function checkFamilies(reviewer, judge) {
	if (reviewer.family === judge.family) {
		throw new Error(
			`The judge must be from another model family than the reviewer: both are ${reviewer.family}.`,
		);
	}
}

/**
 * Whether this engine can keep the reviewer's reads inside the replay checkout on this system.
 * Codex restricts reads with a permissions profile, which its Windows sandbox cannot enforce (it
 * needs read access to the whole disk), so there the reviewer must be claude.
 */
export function checkReviewerBoundary(reviewer, platform = process.platform) {
	if (reviewer.engine === "codex" && platform === "win32") {
		throw new Error(
			"A codex reviewer cannot be confined to the replay checkout on Windows. Use --reviewer claude:<model> with --judge codex:<model>, or run on Linux or macOS.",
		);
	}
}

const BASE_ENV = [
	"PATH",
	"PATHEXT",
	"SYSTEMROOT",
	"SYSTEMDRIVE",
	"WINDIR",
	"COMSPEC",
	"LANG",
	"LC_ALL",
	"TERM",
	"TZ",
	"SSL_CERT_FILE",
	"NODE_EXTRA_CA_CERTS",
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"NO_PROXY",
	"ALL_PROXY",
	"CLAUDE_CODE_GIT_BASH_PATH",
];
// The only secrets the reviewer's process gets: the login of the engine it runs.
const ENGINE_ENV = {
	codex: ["OPENAI_API_KEY", "CODEX_API_KEY"],
	claude: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
};

/** The reviewer's environment: the allowlist, and a home, temp and config folder inside `home`. */
export function reviewerEnv(engine, host, home, platform = process.platform) {
	const env = {};
	const allowed = new Set([...BASE_ENV, ...(ENGINE_ENV[engine] ?? [])]);
	for (const [key, value] of Object.entries(host)) {
		const name = key.toUpperCase();
		// Windows names ignore case; elsewhere only NAME and name (for the proxy variables) count.
		const spelled = platform === "win32" || key === name || key === name.toLowerCase();
		if (value !== undefined && allowed.has(name) && spelled) env[key] = value;
		// A relative PATH entry would be read against the checkout, which is the program's folder.
		if (name === "PATH" && env[key] !== undefined) {
			env[key] = env[key].split(delimiter).filter(isAbsolute).join(delimiter);
		}
	}
	Object.assign(env, {
		HOME: home,
		USERPROFILE: home,
		APPDATA: join(home, "AppData", "Roaming"),
		LOCALAPPDATA: join(home, "AppData", "Local"),
		XDG_CONFIG_HOME: join(home, ".config"),
		TMPDIR: join(home, "tmp"),
		TEMP: join(home, "tmp"),
		TMP: join(home, "tmp"),
		CODEX_HOME: join(home, ".codex"),
		CLAUDE_CONFIG_DIR: join(home, ".claude"),
		// No git settings of the user, and nothing to ask for a password.
		GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_TERMINAL_PROMPT: "0",
	});
	return env;
}

const TIMEOUT_MS = 20 * 60 * 1000;

/** The file that holds an engine's login, in the user's own configuration folder. */
function loginOf(engine, host, platform) {
	if (engine === "codex") {
		return {
			from: join(envGet(host, "CODEX_HOME", platform) ?? join(homedir(), ".codex"), "auth.json"),
			dir: ".codex",
			name: "auth.json",
		};
	}
	return {
		from: join(
			envGet(host, "CLAUDE_CONFIG_DIR", platform) ?? join(homedir(), ".claude"),
			".credentials.json",
		),
		dir: ".claude",
		name: ".credentials.json",
	};
}

/** TOML literal strings cannot hold a quote or a line break. */
const tomlPath = (path) => {
	if (/['\r\n]/.test(path))
		throw new Error(`The replay folder cannot be named in a profile: ${path}`);
	return `'${path.replaceAll("\\", "/")}'`;
};

/**
 * The Codex package folders its own sandboxed commands need to execute, for the verified
 * user-local npm layout `<root>/@openai/codex/bin`, whose native runtime is the sibling
 * `codex-<platform>-*` package. Null anywhere else: a shimmed bin, a global install or a
 * folder that only happens to hold codex is unverified, and an unverified layout must never
 * become a silent read grant of whatever folder the executable sits in.
 */
function codexRuntimeReads(host, platform) {
	try {
		const executable = realpathSync(resolveExecutable("codex", host, platform));
		const bin = dirname(executable);
		const pkg = dirname(bin);
		const scope = dirname(pkg);
		if (basename(bin) !== "bin" || basename(pkg) !== "codex" || basename(scope) !== "@openai")
			return null;
		// The launcher is a thin wrapper: the binary it invokes lives in the native sibling
		// package, whose exact name the pinned layout itself declares in the launcher's own
		// optionalDependencies. Anything the package does not declare is not granted, and the
		// grant is the two package folders exactly — never the scope, never a parent.
		const declared = JSON.parse(
			readFileSync(join(pkg, "package.json"), "utf8"),
		).optionalDependencies;
		const nativeName = `@openai/codex-${platform}-${process.arch}`;
		if (
			!declared ||
			typeof declared !== "object" ||
			!Object.hasOwn(declared, nativeName) ||
			typeof declared[nativeName] !== "string" ||
			declared[nativeName] === ""
		)
			return null;
		const native = join(scope, basename(nativeName));
		// A symlink or escape that leaves the scope is not the pinned layout: the real path
		// must be exactly the direct child of the scope, compared in real paths so a linked
		// parent (macOS /tmp, for one) does not falsify it. And it must be the package
		// directory — a regular file at the same name resolves just as well and is nothing.
		if (
			realpathSync(native) !== join(realpathSync(scope), basename(nativeName)) ||
			!statSync(native).isDirectory()
		)
			return null;
		return [pkg, native];
	} catch {
		return null;
	}
}

/**
 * The command, arguments and environment that run `engine` as the reviewer in `cwd`. Pure: nothing
 * is started or written. `file` is where codex writes its reply. With `transcript` the reply is the
 * session's transcript, one JSON event per line (claude only): the confinement flags stay the same
 * and only the output format differs.
 */
export function reviewerLaunch(
	engine,
	{ cwd, home, file, host = process.env, platform, transcript = false },
) {
	const system = platform ?? process.platform;
	checkReviewerBoundary(engine, system);
	const env = reviewerEnv(engine.engine, host, home, system);
	if (transcript && engine.engine !== "claude" && engine.engine !== "codex") {
		throw new Error(`No transcript of a ${engine.engine} reviewer's tool calls can be read yet`);
	}
	if (engine.engine === "codex") {
		const verified = codexRuntimeReads(host, system);
		if (verified === null) {
			throw new Error(
				"The codex install's layout is not the verified npm one, so its read grant cannot be narrowed to the runtime files: the reviewer is not started.",
			);
		}
		const runtimeReads = verified.filter((path) => path !== cwd);
		const filesystem = [
			'":minimal"="read"',
			`${tomlPath(cwd)}="read"`,
			...runtimeReads.map((path) => `${tomlPath(path)}="read"`),
		].join(", ");
		return {
			command: "codex",
			env,
			args: [
				"exec",
				"--ephemeral",
				"-m",
				engine.model,
				"-C",
				cwd,
				...(transcript ? [] : ["-o", file]),
				// Reads: the system paths a program needs and the replay checkout, nothing else. No network.
				"-c",
				'default_permissions="replay"',
				"-c",
				`permissions.replay.filesystem={${filesystem}}`,
				"-c",
				"permissions.replay.network.enabled=false",
				// The profile's network switch covers commands. Codex's own hosted web search is a
				// separate tool (cached by default) that could look the fix up, so it is turned off.
				"-c",
				'web_search="disabled"',
				// The preflight reads the events from stdout. The rows read only the reply file.
				...(transcript ? ["--json"] : []),
				"-",
			],
		};
	}
	return {
		command: "claude",
		env,
		args: [
			"-p",
			"--model",
			engine.model,
			"--no-session-persistence",
			// The file tools stay inside the working folder, user settings and MCP servers are ignored,
			// and nothing that runs a command or reaches the network is on.
			"--restricted",
			"--strict-mcp-config",
			"--disable-slash-commands",
			"--tools",
			"Read,Grep,Glob",
			"--allowedTools",
			"Read,Grep,Glob",
			// The one difference of the preflight's launch is the output format: the session's events,
			// not the reply with its usage (tokens, cost) that the rows read.
			...(transcript
				? ["--output-format", "stream-json", "--verbose"]
				: ["--output-format", "json"]),
		],
	};
}

/**
 * Asks one model for a reply to `prompt`, working in `cwd`, and returns the reply's text. With
 * `transcript` (a claude reviewer) it returns the session's transcript instead, one event a line.
 */
export async function ask(
	engine,
	prompt,
	cwd,
	{ role = "judge", host = process.env, platform, transcript = false, onUsage } = {},
) {
	if (transcript && role !== "reviewer") throw new Error("Only a reviewer has a transcript");
	const started = Date.now();
	const { text, usage } =
		role === "reviewer"
			? await askReviewer(engine, prompt, cwd, host, platform, transcript)
			: await askJudge(engine, prompt, cwd, host, platform);
	// After the reply only: a call that failed has no figures to give, and its row is a miss.
	onUsage?.({
		role,
		engine: engine.engine,
		model: engine.model,
		ms: Date.now() - started,
		...usage,
	});
	return text;
}

async function askJudge(engine, prompt, cwd, host, platform) {
	if (engine.engine === "codex") {
		const dir = await mkdtemp(join(tmpdir(), "replay-reply-"));
		const file = join(dir, "reply.txt");
		try {
			// The reply comes from the file; stdout carries the events, whose last turns hold the usage.
			const events = await runCommand(
				"codex",
				["exec", "-s", "read-only", "--ephemeral", "-m", engine.model, "--json", "-o", file, "-"],
				{ cwd, input: prompt, timeoutMs: TIMEOUT_MS, env: host, platform },
			);
			return { text: await readFile(file, "utf8"), usage: readCodexUsage(events) };
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}
	return readClaudeReply(
		await runCommand(
			"claude",
			[
				"-p",
				"--model",
				engine.model,
				"--no-session-persistence",
				"--tools",
				"Read,Grep,Glob",
				"--allowedTools",
				"Read,Grep,Glob",
				"--output-format",
				"json",
			],
			{ cwd, input: prompt, timeoutMs: TIMEOUT_MS, env: host, platform },
		),
	);
}

async function askReviewer(engine, prompt, cwd, host, platform, transcript) {
	const system = platform ?? process.platform;
	checkReviewerBoundary(engine, system);
	// A folder of its own, outside the replay checkout, that holds the login and nothing else.
	const home = await mkdtemp(join(tmpdir(), "replay-home-"));
	try {
		const login = loginOf(engine.engine, host, system);
		await mkdir(join(home, login.dir), { recursive: true });
		await mkdir(join(home, "tmp"), { recursive: true });
		await copyFile(login.from, join(home, login.dir, login.name)).catch((error) => {
			// An API key in the environment is a login too.
			if (error?.code !== "ENOENT") throw error;
		});
		const file = join(home, "tmp", "reply.txt");
		const launch = reviewerLaunch(engine, {
			cwd,
			home,
			file,
			host,
			platform: system,
			transcript,
		});
		const out = await runCommand(launch.command, launch.args, {
			cwd,
			input: prompt,
			timeoutMs: TIMEOUT_MS,
			env: launch.env,
			platform: system,
		});
		// A transcript is the evidence itself and is returned whole. A codex reviewer's reply is its
		// file, and its usage is not read (no codex reviewer is admitted yet).
		if (transcript) return { text: out, usage: null };
		if (engine.engine === "codex") return { text: await readFile(file, "utf8"), usage: null };
		return readClaudeReply(out);
	} finally {
		await rm(home, { recursive: true, force: true, maxRetries: 3 });
	}
}

/**
 * Where the object that opens at `start` closes, tracking quoted strings and escapes, or -1 when
 * it never closes (or closes with the wrong bracket).
 */
function closingBrace(text, start) {
	const open = [];
	let inString = false;
	let escaped = false;
	for (let i = start; i < text.length; i++) {
		const char = text[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === '"') inString = false;
			continue;
		}
		if (char === '"') inString = true;
		else if (char === "{" || char === "[") open.push(char);
		else if (char === "}" || char === "]") {
			if (open.pop() !== (char === "}" ? "{" : "[")) return -1;
			if (open.length === 0) return i;
		}
	}
	return -1;
}

/**
 * The first complete JSON object in a reply, however much prose or fencing surrounds it. Each
 * candidate is read whole: one that is malformed is passed over as a whole, never entered, so an
 * object nested inside a broken one is not taken for the answer.
 */
export function jsonIn(text) {
	// A `{` followed by a quoted key is a place an object may start: prose before it may hold braces
	// of its own, as in "foo() {} first".
	const start = /\{(?=\s*")/g;
	for (let match = start.exec(text); match; match = start.exec(text)) {
		const end = closingBrace(text, match.index);
		// A candidate that never closes is cut off: what sits inside it is not the answer either.
		if (end < 0) break;
		try {
			return JSON.parse(text.slice(match.index, end + 1));
		} catch {
			start.lastIndex = end + 1;
		}
	}
	throw new Error("The reply holds no JSON object");
}
