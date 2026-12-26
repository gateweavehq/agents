/**
 * The tools of a turn with a sandbox: running commands, and reading, writing, editing, finding and
 * searching files on the conversation's own Linux machine (`./sandbox.ts`). They reach it through
 * `SandboxPort`, so the tests can stand a fake in for the container. Each call joins the trace
 * like an MCP server's, with its sizes and never its content.
 *
 * Only `run_command` needs a machine. The five tools for files ask for a `FilePort`: files read
 * and written whole, listed by a glob and searched. A sandbox answers it through `sandboxFiles`,
 * with ripgrep for the last two, so files kept some other way can stand behind the same tools
 *: `FileStore` in `./file-store.ts` keeps a repository's files in the conversation's
 * own SQLite. What a port answers is written down at `SearchResult`, and what it says of itself
 * to the model at `FileWords`.
 */
import { SANDBOX_IDLE_MINUTES, SANDBOX_REPOSITORY_PATH } from "@gateweave/agents-model";
import {
	boolean,
	integer,
	maxLength,
	maxValue,
	minLength,
	minValue,
	object,
	pipe,
	string,
} from "@gateweave/agents-model/schema";
import { type ToolSet, tool } from "ai";
import * as v from "valibot";
import { toolInput } from "./tool-schema";
import { traced } from "./tools";
import type { RunRecorder } from "./trace";

/** Where the sandbox keeps the work; relative paths start here. */
export const SANDBOX_ROOT = "/workspace";

/** The server the trace names for these tools. */
export const SANDBOX_SERVER = "sandbox";

/** Minutes without a request after which a sandbox stops, and its files with it. */
export const IDLE_MINUTES = SANDBOX_IDLE_MINUTES;

export const SANDBOX_LIMITS = {
	/** Seconds a command may run when the model does not say, and at most. */
	commandSeconds: 120,
	maxCommandSeconds: 600,
	/** Seconds a search or a listing of files may take. */
	searchSeconds: 60,
	/** Lines and UTF-8 bytes `read_file` returns at once, and characters of each line. */
	readLines: 2_000,
	readBytes: 16 * 1_024,
	lineLength: 2_000,
	/** Characters `write_file` takes, and a command line. */
	written: 1_000_000,
	command: 20_000,
};

/** How a command went: its exit code and bounded output. Search keeps stdout rows separate from diagnostics. */
export interface CommandResult {
	exitCode: number;
	output: string;
	/** It ran out of time and was stopped. */
	timedOut: boolean;
	/** The command never started, so `exitCode` is the sandbox's, not the command's. */
	notStarted?: boolean;
	/** Confirmed full combined output, kept until this sandbox stops. */
	outputPath?: string;
	/** Bytes of output the bound left out; absent when nothing was left out. */
	omitted?: number;
}

/** A file's text, or why it could not be read, in words the model reads. */
export type ReadResult = { content: string } | { error: string };

/** How many bytes went into the file, or why none did. */
export type WriteResult = { written: number } | { error: string };

/** That the file is gone, or why it is not, in words the model reads. */
export type DeleteResult = { deleted: true } | { error: string };

/**
 * What a listing or a search found, as the text the model reads; or why it could not look, in
 * words the model reads.
 *
 * The text is in ripgrep's format, and the format is part of the port. A sandbox's answer is
 * ripgrep's own output, bounded by whole matching lines in the sandbox; so every port writes
 * the same text rather than hand over results for the tools to format:
 *
 * - One result to a line, each line ended by a newline, the last one too.
 * - A listing's line is the file's absolute path. Lines are sorted by path, one part of the path
 *   at a time and each part by its bytes, so `src/a/x.ts` comes before `src/a.ts` and `B.ts`
 *   before `a.ts`.
 * - A search's line is `path:line:text`: the absolute path, the line's number from 1, and the
 *   line without its newline; a carriage return before the newline stays. When `query.path` is
 *   a file and not a directory, the path and its colon are left out (`line:text`), as ripgrep
 *   leaves them out for one file. A matching line of more than 500 bytes, counted with the
 *   newline that ends it, is given as `[Omitted long matching line]` in place of its text. A
 *   file named itself is searched, and listed, whatever the glob. A byte order mark at a file's start is
 *   not part of its first line. The files come in no promised order from a sandbox, where
 *   ripgrep searches several at once, and sorted like a listing from `FileStore`.
 * - A search longer than `OUTPUT_LIMIT` UTF-8 bytes keeps its first whole lines and ends with
 *   `[N more]`, counting matching lines left out. A listing still uses command clipping.
 * - `found` is null when nothing matches. `FileStore` never answers an empty string. A sandbox's
 *   port can: it passes on what its command printed, so a command that exits with 0 and prints
 *   nothing comes back as `""`, which the tools then answer with as it is. ripgrep itself exits
 *   with 1 when it finds nothing, which is null here.
 */
export type SearchResult = { found: string | null } | { error: string };

/**
 * What `find_files` and `search` tell the model of the files behind them. The port's owner
 * writes them, since only it knows its rules: which files it leaves out, and what a pattern is.
 */
export interface FileWords {
	/** The description of `find_files`. */
	findFiles: string;
	/** The description of `search`. */
	search: string;
	/** What `search`'s pattern is: a regular expression, or text as it is written. */
	pattern: string;
}

/** What `search` looks for, and where. */
export interface SearchQuery {
	/** The pattern, as the model gave it. */
	pattern: string;
	/** The file or directory to search. */
	path: string;
	/** Only files whose paths match this glob, when there is one. */
	glob?: string;
	ignoreCase: boolean;
}

/** What the tools need of a sandbox. `RunnerSandbox` is the real one. */
export interface SandboxPort {
	/** Runs a bash command line in `cwd`, stopped after `timeoutSeconds`. */
	run(
		command: string,
		cwd: string,
		timeoutSeconds: number,
		captureOutput?: boolean,
		/** Search alone streams and counts stdout rows; other calls keep command output behavior. */
		outputMode?: "search",
	): Promise<CommandResult>;
	readFile(path: string): Promise<ReadResult>;
	/** Writes the file, making the directories it needs. */
	writeFile(path: string, content: string): Promise<WriteResult>;
}

/**
 * What the tools for files need: a sandbox's two calls for whole files, and a listing and a search
 * in place of `run`. Paths are absolute and plain, as `sandboxPath` leaves them.
 */
export interface FilePort {
	readFile(path: string): Promise<ReadResult>;
	/** Writes the file, making the directories it needs. */
	writeFile(path: string, content: string): Promise<WriteResult>;
	/** The files under `directory` whose paths match the glob, one to a line, sorted by path. */
	findFiles(pattern: string, directory: string): Promise<SearchResult>;
	/** The lines that match, each as path:line:text. */
	search(query: SearchQuery): Promise<SearchResult>;
	/** What the listing and the search say of themselves; a sandbox's words when left out. */
	readonly words?: FileWords;
}

/**
 * Files that can also be taken away one at a time. A sandbox's can, with `rm`, though its model
 * has `run_command` for that and is offered no tool for it; `delete_file` is for files that no
 * command reaches (`deletingFileTools`).
 */
export interface DeletingFilePort extends FilePort {
	/** Deletes the file. A directory is not deleted this way. */
	deleteFile(path: string): Promise<DeleteResult>;
}

/** What a sandbox's listing and search say: ripgrep's rules. */
export const SANDBOX_FILE_WORDS: FileWords = {
	findFiles:
		"Lists the files whose paths match a glob, such as **/*.ts or src/**/test_*.py, sorted by path. Files git ignores are left out, and so is .git.",
	search:
		"Searches files for a regular expression with ripgrep, and lists each matching line as path:line:text. Files git ignores are left out, and so is .git.",
	pattern: "The regular expression (Rust syntax)",
};

/**
 * A path the model gave, made absolute and plain, or null when it leads out of the sandbox's root.
 * It keeps the file tools to the work; it is not a wall, since a command can read anything on a
 * machine that holds nothing but the work.
 */
export function sandboxPath(path: string): string | null {
	const parts: string[] = [];
	const absolute = path.startsWith("/") ? path : `${SANDBOX_ROOT}/${path}`;
	for (const part of absolute.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (parts.pop() === undefined) return null;
		} else {
			parts.push(part);
		}
	}
	const plain = `/${parts.join("/")}`;
	return plain === SANDBOX_ROOT || plain.startsWith(`${SANDBOX_ROOT}/`) ? plain : null;
}

/** The sandbox's tools for one turn, traced in `run`: `run_command`, then the tools for files. */
export function sandboxTools(
	sandbox: SandboxPort,
	run: RunRecorder,
	idleMinutes = IDLE_MINUTES,
): ToolSet {
	const tools: ToolSet = {
		run_command: tool({
			description: `Runs a bash command line on this conversation's Linux machine and returns its exit code and output, stdout and stderr together; long output keeps its start and end and may give the path to its complete log. It is Debian with Node.js 24, npm, Python 3, git, ripgrep (rg), curl and jq. Package registries (npm, PyPI, crates.io, Go modules) can be downloaded from; no other address can be reached. Files stay between turns while the machine is in use; after ${idleMinutes} minutes without use it stops, and the next command starts on an empty one. Nothing reads from stdin, so commands that ask questions must be told the answers.`,
			inputSchema: toolInput(
				object({
					command: pipe(
						string(),
						minLength(1),
						maxLength(SANDBOX_LIMITS.command),
						v.description("The command line"),
					),
					cwd: v.pipe(
						v.optional(pipe(string(), maxLength(1_000))),
						v.description(`The directory it runs in; ${SANDBOX_ROOT} when left out`),
					),
					timeout_seconds: v.pipe(
						v.optional(v.pipe(integer(), minValue(1), maxValue(SANDBOX_LIMITS.maxCommandSeconds))),
						v.description(
							`When to stop it, in seconds; ${SANDBOX_LIMITS.commandSeconds} when left out, at most ${SANDBOX_LIMITS.maxCommandSeconds}`,
						),
					),
				}),
			),
			execute: async ({ command, cwd, timeout_seconds }) => {
				const seconds = timeout_seconds ?? SANDBOX_LIMITS.commandSeconds;
				const result = await sandbox.run(command, within(cwd ?? SANDBOX_ROOT), seconds, true);
				return describeCommand(result, seconds);
			},
		}),
	};
	return { ...tracedTools(tools, run), ...fileTools(sandboxFiles(sandbox), run) };
}

/** The tools that read, write, edit, find and search files, traced in `run`. */
export function fileTools(files: FilePort, run: RunRecorder, writes = pathWrites()): ToolSet {
	const words = files.words ?? SANDBOX_FILE_WORDS;
	const tools: ToolSet = {
		read_file: tool({
			description: `Reads a text file, each line after its number and a tab, up to ${SANDBOX_LIMITS.readLines} lines and ${SANDBOX_LIMITS.readBytes} UTF-8 bytes at a time. The numbers are not part of the file: leave them out of edit_file.`,
			inputSchema: toolInput(
				object({
					path: pipe(
						string(),
						minLength(1),
						maxLength(1_000),
						v.description(`Absolute, or from ${SANDBOX_ROOT}`),
					),
					offset: v.pipe(
						v.optional(v.pipe(integer(), minValue(1))),
						v.description("The first line to read; 1 when left out"),
					),
					limit: v.pipe(
						v.optional(v.pipe(integer(), minValue(1), maxValue(SANDBOX_LIMITS.readLines))),
						v.description(`How many lines; ${SANDBOX_LIMITS.readLines} when left out`),
					),
				}),
			),
			execute: async ({ path, offset = 1, limit = SANDBOX_LIMITS.readLines }) => {
				const file = within(path);
				return numbered(file, await readText(files, file), offset, limit);
			},
		}),
		write_file: tool({
			description:
				"Writes a file whole, making it and its directories when they do not exist, and replacing what it held when it does. To change part of a file, use edit_file.",
			inputSchema: toolInput(
				object({
					path: pipe(
						string(),
						minLength(1),
						maxLength(1_000),
						v.description(`Absolute, or from ${SANDBOX_ROOT}`),
					),
					content: pipe(
						string(),
						maxLength(SANDBOX_LIMITS.written),
						v.description("Everything the file holds"),
					),
				}),
			),
			execute: async ({ path, content }) => {
				const file = within(path);
				return writes(file, async () => {
					const result = await files.writeFile(file, content);
					if ("error" in result) throw new Error(result.error);
					return `Wrote ${result.written} bytes to ${file}.`;
				});
			},
		}),
		edit_file: tool({
			description:
				"Replaces text in a file with new text. The old text must be in the file exactly as written there, whitespace included, and only once unless replace_all is set; read the file first.",
			inputSchema: toolInput(
				object({
					path: pipe(
						string(),
						minLength(1),
						maxLength(1_000),
						v.description(`Absolute, or from ${SANDBOX_ROOT}`),
					),
					old_text: pipe(
						string(),
						minLength(1),
						maxLength(SANDBOX_LIMITS.written),
						v.description("The text to replace"),
					),
					new_text: pipe(
						string(),
						maxLength(SANDBOX_LIMITS.written),
						v.description("What replaces it"),
					),
					replace_all: v.pipe(
						v.optional(boolean()),
						v.description("Replace every place it is found, not just one"),
					),
				}),
			),
			execute: async ({ path, old_text, new_text, replace_all = false }) => {
				const file = within(path);
				if (old_text === new_text) throw new Error("The new text is the same as the old.");
				return writes(file, async () => {
					const content = await readText(files, file);
					const found = content.split(old_text).length - 1;
					if (found === 0) {
						throw new Error(
							`The text to replace is not in ${file}. Read the file again and copy the text exactly, whitespace included.`,
						);
					}
					if (found > 1 && !replace_all) {
						throw new Error(
							`The text to replace is in ${file} ${found} times. Give more of the text around it so that it is found once, or set replace_all.`,
						);
					}
					const at = content.indexOf(old_text);
					const changed = replace_all
						? content.split(old_text).join(new_text)
						: `${content.slice(0, at)}${new_text}${content.slice(at + old_text.length)}`;
					const result = await files.writeFile(file, changed);
					if ("error" in result) throw new Error(result.error);
					const replaced = replace_all ? found : 1;
					return `Replaced ${replaced === 1 ? "1 place" : `${replaced} places`} in ${file}.`;
				});
			},
		}),
		find_files: tool({
			description: words.findFiles,
			inputSchema: toolInput(
				object({
					pattern: pipe(string(), minLength(1), maxLength(1_000), v.description("The glob")),
					path: v.pipe(
						v.optional(pipe(string(), maxLength(1_000))),
						v.description(`The directory to look in; ${SANDBOX_ROOT} when left out`),
					),
				}),
			),
			execute: async ({ pattern, path }) => {
				const directory = within(path ?? SANDBOX_ROOT);
				return foundOr("No files match.", await files.findFiles(pattern, directory));
			},
		}),
		search: tool({
			description: words.search,
			inputSchema: toolInput(
				object({
					pattern: pipe(string(), minLength(1), maxLength(1_000), v.description(words.pattern)),
					path: v.pipe(
						v.optional(pipe(string(), maxLength(1_000))),
						v.description(`A file or directory to search; ${SANDBOX_ROOT} when left out`),
					),
					glob: v.pipe(
						v.optional(pipe(string(), maxLength(1_000))),
						v.description("Only files whose paths match this glob, such as *.ts"),
					),
					ignore_case: v.pipe(v.optional(boolean()), v.description("Match regardless of case")),
				}),
			),
			execute: async ({ pattern, path, glob, ignore_case = false }) => {
				const target = within(path ?? SANDBOX_ROOT);
				const query = { pattern, path: target, glob, ignoreCase: ignore_case };
				return foundOr("No line matches.", await files.search(query));
			},
		}),
	};
	return tracedTools(tools, run);
}

/**
 * The tools for files with `delete_file` after them: for files no command reaches, where a file
 * goes only this way. A sandbox's turn is not offered it; there `run_command` deletes.
 */
export function deletingFileTools(files: DeletingFilePort, run: RunRecorder): ToolSet {
	const writes = pathWrites();
	const tools: ToolSet = {
		delete_file: tool({
			description:
				"Deletes a file. A directory is gone once the files in it are; it is not deleted by its own path.",
			inputSchema: toolInput(
				object({
					path: pipe(
						string(),
						minLength(1),
						maxLength(1_000),
						v.description(`Absolute, or from ${SANDBOX_ROOT}`),
					),
				}),
			),
			execute: async ({ path }) => {
				const file = within(path);
				return writes(file, async () => {
					const result = await files.deleteFile(file);
					if ("error" in result) throw new Error(result.error);
					return `Deleted ${file}.`;
				});
			},
		}),
	};
	return { ...fileTools(files, run, writes), ...tracedTools(tools, run) };
}

/**
 * Serializes what is written to one path, so two calls of one step cannot interleave a read and
 * a write of the same file: a model's tool calls run concurrently, and without this the second
 * `edit_file` reads before the first has written and its write takes the first's place.
 */
function pathWrites(): <T>(path: string, work: () => Promise<T>) => Promise<T> {
	const tails = new Map<string, Promise<void>>();
	return (path, work) => {
		const tail = tails.get(path) ?? Promise.resolve();
		const mine = tail.then(work, work);
		const settled = mine.then(
			() => undefined,
			() => undefined,
		);
		tails.set(path, settled);
		void settled.finally(() => {
			if (tails.get(path) === settled) tails.delete(path);
		});
		return mine;
	};
}

/**
 * A sandbox's files as the tools for files reach them. The files are on its disk, so it lists and
 * searches them with ripgrep, and deletes one with `rm`, each run as a command.
 */
export function sandboxFiles(sandbox: SandboxPort): DeletingFilePort {
	const ripgrep = async (command: string, search = false) =>
		ripgrepOutcome(
			await sandbox.run(
				command,
				SANDBOX_ROOT,
				SANDBOX_LIMITS.searchSeconds,
				false,
				search ? "search" : undefined,
			),
		);
	return {
		words: SANDBOX_FILE_WORDS,
		readFile: (path) => sandbox.readFile(path),
		writeFile: (path, content) => sandbox.writeFile(path, content),
		deleteFile: async (path) => {
			const removed = await sandbox.run(
				`rm -- ${quote(path)}`,
				SANDBOX_ROOT,
				SANDBOX_LIMITS.searchSeconds,
			);
			if (removed.timedOut) return { error: `${path} was not deleted in time.` };
			if (removed.exitCode === 0) return { deleted: true };
			return { error: removed.output.trim() || `${path} could not be deleted.` };
		},
		findFiles: async (pattern, directory) => {
			const listed = await ripgrep(
				`rg --files --hidden --sort path --glob '!.git' --glob ${quote(pattern)} -- ${quote(directory)}`,
			);
			if ("error" in listed || listed.found === null) return listed;
			return { found: await withoutIgnored(sandbox, listed.found) };
		},
		search: ({ pattern, path, glob, ignoreCase }) =>
			ripgrep(
				[
					"rg --line-number --no-heading --color never --hidden --max-columns 500 --glob '!.git' --glob '!**/.git/**'",
					ignoreCase ? "--ignore-case" : "",
					glob ? `--glob ${quote(glob)}` : "",
					`-e ${quote(pattern)} -- ${quote(path)}`,
				]
					.filter(Boolean)
					.join(" "),
				true,
			),
	};
}

/** The most of one `git check-ignore` command's quoted paths, so any listing stays short commands. */
const IGNORED_CHECK_CHARS = 12_000;

/**
 * The listed paths the tool's words leave out: what lies in `.git`, and what git ignores. A glob
 * given to ripgrep outranks both the ignore rules and any negated glob, so ripgrep cannot be
 * asked for either; `.git` is dropped here, and the rest is asked of git, in chunks. What git
 * cannot say — no repository, a command that fails — leaves those paths as ripgrep gave them,
 * which is what the rules mean outside a repository anyway.
 */
async function withoutIgnored(sandbox: SandboxPort, found: string): Promise<string | null> {
	const paths = found
		.split("\n")
		.filter((line) => line !== "" && !line.split("/").includes(".git"));
	if (paths.length === 0) return found === "" ? "" : null;
	const repo = SANDBOX_REPOSITORY_PATH;
	const inside = paths.filter((path) => path.startsWith(`${repo}/`));
	if (inside.length === 0) return paths.map((path) => `${path}\n`).join("");
	const rel = (path: string) => path.slice(repo.length + 1);
	const ignored = new Set<string>();
	for (let start = 0; start < inside.length; ) {
		const chunk: string[] = [];
		let size = 0;
		let end = start;
		while (end < inside.length) {
			const word = quote(rel(inside[end] ?? ""));
			const added = chunk.length === 0 ? word.length : word.length + 1;
			if (chunk.length > 0 && size + added > IGNORED_CHECK_CHARS) break;
			chunk.push(word);
			size += added;
			end += 1;
		}
		// core.quotePath=false: check-ignore otherwise C-quotes non-ASCII names, which no
		// listed path ever equals, so an ignored `é.log` would stay listed.
		const checked = await sandbox.run(
			`git -C ${quote(repo)} -c core.quotePath=false check-ignore -- ${chunk.join(" ")}`,
			SANDBOX_ROOT,
			SANDBOX_LIMITS.searchSeconds,
		);
		if (checked.timedOut || (checked.exitCode !== 0 && checked.exitCode !== 1)) {
			return paths.map((path) => `${path}\n`).join("");
		}
		for (const line of checked.output.split("\n")) if (line !== "") ignored.add(line);
		start = end;
	}
	const kept = paths.filter((path) => !path.startsWith(`${repo}/`) || !ignored.has(rel(path)));
	return kept.length === 0 ? null : kept.map((path) => `${path}\n`).join("");
}

/** Each tool as the trace records it, under the sandbox's name, with the reason a call failed. */
function tracedTools(tools: ToolSet, run: RunRecorder): ToolSet {
	return Object.fromEntries(
		Object.entries(tools).map(([name, each]) => [
			name,
			traced(each, SANDBOX_SERVER, name, run, { showErrors: true, sandboxed: true }),
		]),
	);
}

/** `path` under the sandbox's root, or a failure the model reads. */
function within(path: string): string {
	const plain = sandboxPath(path);
	if (plain === null) throw new Error(`${path} is outside ${SANDBOX_ROOT}, where the work is.`);
	return plain;
}

async function readText(files: FilePort, file: string): Promise<string> {
	const result = await files.readFile(file);
	if ("error" in result) throw new Error(result.error);
	return result.content;
}

/** What a listing or a search answers the model: its lines, `none` for none, or its failure. */
function foundOr(none: string, result: SearchResult): string {
	if ("error" in result) throw new Error(result.error);
	return result.found ?? none;
}

function describeCommand(
	{ exitCode, output, timedOut, outputPath }: CommandResult,
	seconds: number,
): string {
	const status = timedOut
		? `It was stopped after ${seconds} seconds.`
		: `It exited with code ${exitCode}.`;
	const log = outputPath
		? `\n\nComplete combined output: ${outputPath}. If read_file says the log is too large, read a chunk with run_command, for example tail -c 6000 ${outputPath}.`
		: "";
	return (output.trim() === "" ? `${status} It printed nothing.` : `${status}\n\n${output}`) + log;
}

/** The lines asked for, numbered, with where the rest is when there is more. */
function numbered(file: string, content: string, offset: number, limit: number): string {
	if (content === "") return `${file} is empty.`;
	const lines = content.endsWith("\n") ? content.slice(0, -1).split("\n") : content.split("\n");
	if (offset > lines.length) return `${file} has ${lines.length} lines; none from ${offset}.`;
	const encoder = new TextEncoder();
	const shown: string[] = [];
	let bytes = 0;
	let continuation = "";
	for (let index = offset - 1; index < lines.length && shown.length < limit; index++) {
		const line = lines[index] ?? "";
		let cut = line;
		if (line.length > SANDBOX_LIMITS.lineLength) {
			let end = SANDBOX_LIMITS.lineLength;
			const lastCode = line.charCodeAt(end - 1);
			const nextCode = line.charCodeAt(end);
			if (lastCode >= 0xd800 && lastCode <= 0xdbff && nextCode >= 0xdc00 && nextCode <= 0xdfff) {
				end--;
			}
			cut = `${line.slice(0, end)}[line cut short]`;
		}
		const numberedLine = `${index + 1}\t${cut}`;
		const nextBytes = bytes + (shown.length > 0 ? 1 : 0) + encoder.encode(numberedLine).length;
		const last = index + 1;
		const hint =
			last < lines.length
				? `\n\n[Lines ${offset} to ${last} of ${lines.length}; read on from ${last + 1}.]`
				: "";
		// The per-line limit leaves room for at least one line and the hint.
		if (nextBytes + encoder.encode(hint).length > SANDBOX_LIMITS.readBytes) {
			break;
		}
		shown.push(numberedLine);
		bytes = nextBytes;
		continuation = hint;
	}
	return shown.join("\n") + continuation;
}

/** ripgrep's answer: what it found, that it found nothing (exit 1), or its complaint. */
function ripgrepOutcome(result: CommandResult): SearchResult {
	if (result.timedOut) return { error: "The search took too long. Narrow it down." };
	if (result.exitCode === 1 && result.output.trim() === "") return { found: null };
	if (result.exitCode !== 0) return { error: result.output.trim() || "The search failed." };
	return { found: result.output };
}

/** A word for bash, quoted so that it is passed as it is. */
function quote(word: string): string {
	return `'${word.replaceAll("'", `'\\''`)}'`;
}
