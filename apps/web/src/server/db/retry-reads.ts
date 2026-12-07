/** How many times a read is sent before its failure is the answer. */
export const READ_ATTEMPTS = 3;

/**
 * How long to wait before the second and the third, in milliseconds. Each is multiplied by a
 * random factor between 0.5 and 1.5, so reads that failed together do not come back together.
 */
const WAITS = [25, 100];

/**
 * A single `select`. The single-statement rule holds for everything that is sent again: D1 runs
 * every statement of a text that holds several, and a later one may write, so a `;` with anything
 * after it but whitespace makes a statement that is sent once. A `;` inside a quoted value does
 * too, which errs the safe way.
 */
function isSingleSelect(query: string): boolean {
	return /^\s*select\b/i.test(query) && !/;\s*\S/.test(query);
}

/** A statement sent alone: one statement only, whatever kind, for the reason isSingleSelect gives. */
function isSingleStatement(query: string): boolean {
	return !/;\s*\S/.test(query);
}

/** The four ways a statement is sent. `bind` only makes another statement. */
const SENDS: ReadonlySet<PropertyKey> = new Set(["all", "raw", "first", "run"]);

/**
 * The failures that pass, each with the name it is logged under. The texts are the ones
 * Cloudflare's D1 error list answers with "Retry the operation", matched the way its "Retry
 * queries" page matches them, and the one the local runtime gives under load. Anything
 * else is the caller's at once: an overloaded database is not helped by more requests, a statement
 * that used too much CPU or memory or returned too much would again, and what is not known here
 * is not known to be safe to repeat. `Can't read from request stream because client disconnected`
 * is left out although the list says to retry it: it may be the caller's own doing, and a resend
 * cannot help a caller who left.
 */
const PASSING: readonly (readonly [label: string, text: string])[] = [
	["connection-lost", "Network connection lost"],
	["storage-reset", "storage caused object to be reset"],
	["code-updated", "reset because its code was updated"],
	["replica-disconnected", "Replica disconnected from primary"],
	["cannot-resolve", "Cannot resolve D1 DB due to transient issue on remote node"],
	["local-commit-token", "Failed to get session commit token"],
];

/**
 * The one failure a write can be sent again after — but only ever a write that is known
 * idempotent. `busy` says nothing about whether the statement ran: the error reaching a worker
 * is a fresh `Error` built from a text alone (the local runtime drops the cause across the RPC
 * boundary), so a genuine pre-execution refusal cannot be told from an ambiguous post-commit
 * one, or from an error whose text merely carries the token — a column's name, say. Cloudflare's
 * own guidance is to retry a write only when repeating it is safe, never on the error's words.
 * What makes repeating safe is the statement, not the failure: `idempotentWrite` below. The
 * token is only the hint that a second try is worth making at all. The local runtime answers it
 * under parallel writes, which is how the browser tests lost a session update and with it the
 * page they were opening.
 */
const BUSY = "SQLITE_BUSY";
export function busy(error: unknown): boolean {
	return error instanceof Error && error.message.includes(BUSY);
}

/**
 * The statement with everything inside strings, quoted names and comments blanked out, so that
 * a keyword inside one is never mistaken for the statement's own. Doubled quotes stay inside
 * their string, the way SQLite escapes them.
 */
function blanked(sql: string): string {
	const chars = [...sql];
	let i = 0;
	while (i < chars.length) {
		const c = chars[i];
		if (c === "'" || c === '"' || c === "`") {
			let j = i + 1;
			while (j < chars.length) {
				if (chars[j] === c) {
					if (chars[j + 1] === c) {
						j += 2;
						continue;
					}
					break;
				}
				j++;
			}
			for (let k = i + 1; k < Math.min(j, chars.length); k++) chars[k] = " ";
			i = j + 1;
		} else if (c === "-" && chars[i + 1] === "-") {
			while (i < chars.length && chars[i] !== "\n") {
				chars[i] = " ";
				i++;
			}
		} else if (c === "/" && chars[i + 1] === "*") {
			chars[i] = " ";
			chars[i + 1] = " ";
			i += 2;
			while (i < chars.length && !(chars[i] === "*" && chars[i + 1] === "/")) {
				chars[i] = " ";
				i++;
			}
			if (i < chars.length) {
				chars[i] = " ";
				chars[i + 1] = " ";
				i += 2;
			}
		} else {
			i++;
		}
	}
	return chars.join("");
}

/** One value a second application cannot change: a parameter or a literal, nothing more. */
const CONSTANT =
	/^(\?\d*|[:@$][a-zA-Z_]\w*|'[^']*'|x'[0-9a-f]*'|-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?|null|true|false)$/i;

/** A column's name, plain or double-quoted — the quoted one's inside is blank in a masked text. */
const COLUMN = /^(?:[a-zA-Z_]\w*|"[^"]*")(?:\s*\.\s*(?:[a-zA-Z_]\w*|"[^"]*"))?$/;

/**
 * Whether sending the statement twice can never change what sending it once did — the only
 * ground on which a write may be sent again, since no failure's text can prove the first one
 * never ran. An `update` qualifies when every value it sets is a parameter or a literal:
 * writing constants is convergent, so a second application after a lost answer lands the same
 * state the first one did, and `set count = count + 1` applied twice is not itself once —
 * anything not plainly constant (a column, a call, arithmetic) is out. A `delete` never
 * qualifies, limited or not: destruction is not convergent. The first pass may have committed
 * before its answer was lost, and rows written since — ones the first pass never saw — match
 * the predicate again, so the replay removes what the one execution was never meant to touch;
 * an exact replay of a lost response deletes both the original row and a newer one. An `insert`
 * never is either: without a unique key the second copy is a second row, and the statement's
 * text cannot say the key is there. Everything else, and anything this cannot parse with
 * certainty, is not — mistaking a write for repeatable costs more than a retry never made.
 */
export function idempotentWrite(query: string): boolean {
	const sql = blanked(query);
	// One statement only: a later one may write differently. A `;` inside a quoted value is
	// blank in the masked text, so it does not err either way.
	if (/;\s*\S/.test(sql)) return false;
	if (/\blimit\b|\border\s+by\b/i.test(sql)) return false;
	if (!/^\s*update\b/i.test(sql)) return false;
	const setKeyword = /\bset\b/i.exec(sql);
	if (!setKeyword) return false;
	// Before `set` there may be only the table it writes: anything else is not read with certainty.
	if (
		!/^\s*update\s+(?:or\s+(?:abort|fail|ignore|replace|rollback)\s+)?(?:"[^"]*"|[\w.]+)\s*$/i.test(
			sql.slice(0, setKeyword.index),
		)
	)
		return false;
	const rest = sql.slice(setKeyword.index + setKeyword[0].length);
	const whereKeyword = /\bwhere\b/i.exec(rest);
	const region = whereKeyword ? rest.slice(0, whereKeyword.index) : rest;
	if (!region.trim()) return false;
	// No parentheses are met in a region of constants, so commas all separate assignments — and
	// where the parsing is unsure, the answer is no.
	if (/[()]/.test(region)) return false;
	for (const part of region.split(",")) {
		const assignment = /^\s*(\S(?:[^=]*\S)?)\s*=\s*([\s\S]+?)\s*$/.exec(part);
		if (!assignment) return false;
		if (!COLUMN.test(assignment[1] ?? "")) return false;
		if (!CONSTANT.test(assignment[2] ?? "")) return false;
	}
	return true;
}

/** The name of a failure that passes, or nothing for one that is thrown as it is. */
export function passing(error: unknown): string | undefined {
	if (!(error instanceof Error)) return undefined;
	return PASSING.find(([, text]) => error.message.includes(text))?.[0];
}

/** What decides the waits. A test gives its own, so that it knows them and does not wait. */
export interface Waiting {
	/** A number from 0 up to 1, as `Math.random` gives. */
	random?: () => number;
	sleep?: (milliseconds: number) => Promise<void>;
}

const pause = (milliseconds: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function sendAgain<Answer>(
	send: () => Promise<Answer>,
	{ random = Math.random, sleep = pause }: Waiting,
	read = true,
) {
	for (let attempt = 1; ; attempt++) {
		try {
			return await send();
		} catch (error) {
			const label = read ? passing(error) : undefined;
			const named = label ?? (busy(error) ? "busy" : undefined);
			if (!named || attempt >= READ_ATTEMPTS) throw error;
			// Never D1's own words: `Failed to parse body as JSON, got: …` can carry what a row held.
			console.warn(
				`d1: a ${read ? "read" : "write"} failed (${named}) and is sent again (attempt ${attempt})`,
			);
			await sleep((WAITS[attempt - 1] ?? 100) * (0.5 + random()));
		}
	}
}

/**
 * The database, with a read that fails for a moment sent again before anyone is told. D1 can fail
 * so (its object restarting, a connection lost), and so can the local runtime under load, which is
 * how this was found: one failed read of a session made a signed-in person's page a 500.
 * D1 retries reads too where it can tell the failure is passing; this covers what is left, and
 * local runs, where nothing retries. After the last attempt the failure reaches the caller as it
 * would have.
 *
 * A single `select` is sent again for a failure in `PASSING` or a busy one, and a write only
 * when `idempotentWrite` knows repeating it safe — applying it twice is applying it once — and
 * the failure carries the busy token, which is no more than the hint that a second try is worth
 * making: the local runtime answers so under parallel writes, and nothing of the kind reaches a
 * production database. Every other failure of a write is ambiguous — it may have happened
 * although its answer was lost — and a batch may hold writes, so those stay the caller's to
 * handle. A session from `withSession` is wrapped the same way.
 *
 */
export function retryingReads(d1: D1Database, waiting: Waiting = {}): D1Database {
	// A deployment without a database serves nothing (`notSetUp` in server.ts): nothing to wrap.
	if (!d1) return d1;
	// `batch` reads its statements' own fields, so it gets the ones D1 made.
	const made = new WeakMap<object, D1PreparedStatement>();

	function watched(
		statement: D1PreparedStatement,
		kind: "read" | "write" | "multi",
	): D1PreparedStatement {
		const proxy = new Proxy(statement, {
			get(target, key) {
				const value: unknown = Reflect.get(target, key, target);
				if (typeof value !== "function") return value;
				if (key === "bind") {
					return (...values: unknown[]) =>
						watched(Reflect.apply(value, target, values) as D1PreparedStatement, kind);
				}
				if (kind !== "multi" && SENDS.has(key)) {
					return (...args: unknown[]) =>
						sendAgain(
							() => Reflect.apply(value, target, args) as Promise<unknown>,
							waiting,
							kind === "read",
						);
				}
				return value.bind(target);
			},
		});
		made.set(proxy, statement);
		return proxy;
	}

	/** The database itself, or a session of it: both prepare, batch and may open a session. */
	function wrapped<Source extends D1Database | D1DatabaseSession>(source: Source): Source {
		return new Proxy(source, {
			get(target, key) {
				const value: unknown = Reflect.get(target, key, target);
				if (typeof value !== "function") return value;
				if (key === "prepare") {
					return (query: string) =>
						watched(
							Reflect.apply(value, target, [query]) as D1PreparedStatement,
							isSingleSelect(query)
								? "read"
								: isSingleStatement(query) && idempotentWrite(query)
									? "write"
									: "multi",
						);
				}
				if (key === "batch") {
					return (statements: D1PreparedStatement[]) =>
						Reflect.apply(value, target, [
							statements.map((statement) => made.get(statement) ?? statement),
						]) as unknown;
				}
				if (key === "withSession") {
					return (...args: unknown[]) =>
						wrapped(Reflect.apply(value, target, args) as D1DatabaseSession);
				}
				// `getBookmark` and the rest answer as they did.
				return value.bind(target);
			},
		});
	}

	return wrapped(d1);
}
