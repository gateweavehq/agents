import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuth } from "../auth/config";
import { createDb } from ".";
import { faulty, LOCAL, migratedD1 } from "./faulty-d1";
import { idempotentWrite, READ_ATTEMPTS, retryingReads } from "./retry-reads";

// A read of D1 that fails for a moment. Under load, the local runtime's D1 answered one
// read of a session with the error below, and a signed-in person's page was a 500 that said
// "Failed to get session". The database here is a real one, with the failure put in front of it.

let real: D1Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
	({ d1: real, dispose } = await migratedD1("retry-reads-test"));
});

afterAll(async () => {
	await dispose?.();
});

let warned: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	warned = vi.spyOn(console, "warn").mockImplementation(() => {});
	// Better Auth logs a session read that failed for good.
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

async function signedUp(d1: D1Database, email: string) {
	const auth = createAuth({
		db: createDb(d1),
		secret: "a-test-secret-that-is-long-enough-for-better-auth",
		baseURL: "https://agents.test",
	});
	const { headers } = await auth.api.signUpEmail({
		body: { name: "Rio", email, password: "a-long-test-password" },
		returnHeaders: true,
	});
	const cookie = headers
		.getSetCookie()
		.map((line) => line.split(";")[0])
		.join("; ");
	return { auth, cookie };
}

/** Everything `console.warn` was given, as one text. */
const logged = () =>
	warned.mock.calls.map((call: unknown[]) => call.map(String).join(" ")).join("\n");

it("answers a session read that failed once", async () => {
	const { database, state } = faulty(real);
	const { auth, cookie } = await signedUp(database, "rio@example.com");

	state.sent.length = 0;
	state.failures = 1;
	const found = await auth.api.getSession({ headers: new Headers({ cookie }) });

	expect(found?.user.email).toBe("rio@example.com");
	expect(state.sent).toHaveLength(2);
	expect(warned).toHaveBeenCalledTimes(1);
});

it("gives up on a read that keeps failing, and answers the next one", async () => {
	const { database, state } = faulty(real);
	const { auth, cookie } = await signedUp(database, "sol@example.com");

	state.sent.length = 0;
	state.failures = READ_ATTEMPTS;
	await expect(auth.api.getSession({ headers: new Headers({ cookie }) })).rejects.toThrow(
		"Failed to get session",
	);
	expect(state.sent).toHaveLength(READ_ATTEMPTS);

	const found = await auth.api.getSession({ headers: new Headers({ cookie }) });
	expect(found?.user.email).toBe("sol@example.com");
});

describe("which failures are sent again", () => {
	// The texts Cloudflare's D1 error list answers with "Retry the operation", as D1 words them,
	// and the local runtime's.
	it.each([
		["connection-lost", "D1_ERROR: Network connection lost."],
		["storage-reset", "D1_ERROR: Internal error in D1 DB storage caused object to be reset."],
		[
			"storage-reset",
			"D1_ERROR: Internal error while starting up D1 DB storage caused object to be reset.",
		],
		["code-updated", "D1_ERROR: D1 DB reset because its code was updated."],
		["replica-disconnected", "D1_ERROR: Replica disconnected from primary."],
		["cannot-resolve", "D1_ERROR: Cannot resolve D1 DB due to transient issue on remote node."],
		["local-commit-token", LOCAL],
	])("a passing one (%s), logged by that name", async (label, message) => {
		const { database, state } = faulty(real);
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = message;

		const rows = await d1.prepare("select ? as n").bind(7).all<{ n: number }>();

		expect(rows.results[0]?.n).toBe(7);
		expect(state.sent).toHaveLength(2);
		expect(logged()).toBe(`d1: a read failed (${label}) and is sent again (attempt 1)`);
	});

	it.each([
		["an overloaded database", "D1_ERROR: D1 DB is overloaded. Requests queued for too long."],
		["a full queue", "D1_ERROR: D1 DB is overloaded. Too many requests queued."],
		["too much CPU", "D1_ERROR: D1 DB exceeded its CPU time limit and was reset."],
		["too much memory", "D1_ERROR: D1 DB's isolate exceeded its memory limit and was reset."],
		[
			"a write that took too long",
			"D1_ERROR: D1 DB storage operation exceeded timeout which caused object to be reset.",
		],
		[
			"too large a result",
			"D1_ERROR: D1 query result exceeded the maximum response size limit of 50 MB",
		],
		["too many requests", "Too many API requests by single worker invocation."],
		// The list says to retry this one, but a resend cannot help a caller who left.
		["a caller who left", "D1_ERROR: Can't read from request stream because client disconnected."],
		["the wrong number of values", "D1_ERROR: Wrong number of parameter bindings for SQL query."],
		["a column that is not there", "D1_COLUMN_NOTFOUND: Column not found (missing)"],
		["one nobody knows", "D1_ERROR: something nobody has seen before"],
	])("not %s: thrown at once", async (_what, message) => {
		const { database, state } = faulty(real);
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = message;

		await expect(d1.prepare("select 1").all()).rejects.toThrow(message);

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
	});

	it("not what SQLite refused, which it would refuse again", async () => {
		const { database, state } = faulty(real);
		const d1 = retryingReads(database);

		await expect(d1.prepare("select * from no_such_table").all()).rejects.toThrow("SQLITE_ERROR");

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
	});
});

it("logs nothing D1 said: its words can carry what a row held", async () => {
	const { database, state } = faulty(real);
	const d1 = retryingReads(database, { random: () => 0 });
	const token = "kJ8sT0kEnT0kEnT0kEnT0kEnT0kEn";
	const address = "someone@example.com";
	state.failures = 1;
	// As workerd words a body it could not read, with a passing failure's text inside it.
	state.message = `D1_ERROR: Failed to parse body as JSON, got: {"token":"${token}","email":"${address}"} Network connection lost.`;

	await d1.prepare("select 1").all();

	expect(warned).toHaveBeenCalledTimes(1);
	expect(logged()).not.toContain(token);
	expect(logged()).not.toContain(address);
	expect(logged()).toBe("d1: a read failed (connection-lost) and is sent again (attempt 1)");
});

it("sends a write once: it may have happened although its answer was lost", async () => {
	const { database, state } = faulty(real);
	const d1 = retryingReads(database);
	state.failures = 1;

	await expect(
		d1
			.prepare("insert into verification (id, identifier, value, expires_at) values (?, ?, ?, ?)")
			.bind("once", "once", "once", 1)
			.run(),
	).rejects.toThrow(LOCAL);

	expect(state.sent).toHaveLength(1);
	expect(warned).not.toHaveBeenCalled();
	// Sent again by hand, it is written once.
	await d1
		.prepare("insert into verification (id, identifier, value, expires_at) values (?, ?, ?, ?)")
		.bind("once", "once", "once", 1)
		.run();
	const rows = await d1.prepare("select id from verification where id = ?").bind("once").all();
	expect(rows.results).toHaveLength(1);
});

it("sends a select once when another statement follows it, which may write", async () => {
	const { database, state } = faulty(real);
	const d1 = retryingReads(database);
	state.failures = 1;

	await expect(
		d1
			.prepare(
				"select 1; insert into verification (id, identifier, value, expires_at) values ('two', 'two', 'two', 1)",
			)
			.all(),
	).rejects.toThrow(LOCAL);

	expect(state.sent).toHaveLength(1);
	expect(warned).not.toHaveBeenCalled();
});

it("still sends again a select that only ends with a semicolon", async () => {
	const { database, state } = faulty(real);
	const d1 = retryingReads(database, { random: () => 0 });
	state.failures = 1;

	const rows = await d1.prepare("select 3 as n;\n").all<{ n: number }>();

	expect(rows.results[0]?.n).toBe(3);
	expect(state.sent).toHaveLength(2);
});

it("leaves a batch to the database as it was given", async () => {
	const d1 = retryingReads(real);
	const [one, two] = await d1.batch<{ n: number }>([
		d1.prepare("select ? as n").bind(1),
		d1.prepare("select ? as n").bind(2),
	]);
	expect([one?.results[0]?.n, two?.results[0]?.n]).toEqual([1, 2]);
});

describe("a session of the database", () => {
	it("has its reads sent again too, and its writes once", async () => {
		const { database, state } = faulty(real);
		const session = retryingReads(database, { random: () => 0 }).withSession("first-primary");

		state.failures = 1;
		const rows = await session.prepare("select ? as n").bind(5).all<{ n: number }>();
		expect(rows.results[0]?.n).toBe(5);
		expect(state.sent).toHaveLength(2);

		state.sent.length = 0;
		state.failures = 1;
		await expect(
			session
				.prepare("insert into verification (id, identifier, value, expires_at) values (?, ?, ?, ?)")
				.bind("in-session", "s", "s", 1)
				.run(),
		).rejects.toThrow(LOCAL);
		expect(state.sent).toHaveLength(1);
	});

	it("keeps its bookmark and its batch", async () => {
		const session = retryingReads(real).withSession("first-primary");
		const unwrapped = real.withSession("first-primary");
		expect(session.getBookmark()).toBe(unwrapped.getBookmark());

		const [one] = await session.batch<{ n: number }>([session.prepare("select ? as n").bind(9)]);
		expect(one?.results[0]?.n).toBe(9);

		await unwrapped.prepare("select 1").all();
		await session.prepare("select 1").all();
		expect(typeof session.getBookmark()).toBe(typeof unwrapped.getBookmark());
	});
});

describe("the waits between attempts", () => {
	/** The waits a read that failed twice asked for, in milliseconds, without waiting them. */
	async function failingTwice(random: () => number) {
		const { database, state } = faulty(real);
		const waits: number[] = [];
		const d1 = retryingReads(database, {
			random,
			sleep: async (milliseconds) => {
				waits.push(milliseconds);
			},
		});
		state.failures = 2;
		await d1.prepare("select 1").all();
		return waits;
	}

	it("are half as long at the least and half as long again at the most", async () => {
		expect(await failingTwice(() => 0)).toEqual([12.5, 50]);
		expect(await failingTwice(() => 0.5)).toEqual([25, 100]);
		expect(await failingTwice(() => 1)).toEqual([37.5, 150]);
	});

	it("differ from one read to the next", async () => {
		const drawn = [0.1, 0.9];
		expect(await failingTwice(() => drawn.shift() ?? 0)).toEqual([15, 140]);
	});
});

describe("a busy write", () => {
	const BUSY_ERROR = "D1_ERROR, SQLITE_BUSY";

	async function withUser(id: string) {
		const { database, state } = faulty(real);
		await database
			.prepare(
				"insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
			)
			.bind(id, "Wren", `${id}@example.com`, 0, 0, 0)
			.run();
		state.sent.length = 0;
		return { database, state };
	}

	it("is sent again when repeating it cannot apply it twice: a constant update", async () => {
		const { database, state } = await withUser("w1");
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = BUSY_ERROR;

		await d1
			.prepare("update user set name = ?, updated_at = ? where id = ?")
			.bind("Renn", 7, "w1")
			.run();

		expect(state.sent).toHaveLength(2);
		expect(logged()).toBe("d1: a write failed (busy) and is sent again (attempt 1)");
		const row = await d1
			.prepare("select name, updated_at from user where id = ?")
			.bind("w1")
			.first<{ name: string; updated_at: number }>();
		expect(row).toEqual({ name: "Renn", updated_at: 7 });
	});

	it("a delete never is: destruction is not convergent, however the failure is worded", async () => {
		const { database, state } = await withUser("wd");
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = BUSY_ERROR;

		await expect(d1.prepare("delete from user where id = ?").bind("wd").run()).rejects.toThrow(
			"SQLITE_BUSY",
		);

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
	});

	it("and the replay of it, row by row: the first row is gone, the newer one stands", async () => {
		const { database, state } = faulty(real);
		await database
			.prepare(
				"insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
			)
			.bind("wd3", "Wren", "wd3@example.com", 0, 0, 0)
			.run();
		const d1 = retryingReads(database, { random: () => 0 });
		state.sent.length = 0;
		state.failures = 1;
		state.message = BUSY_ERROR;
		state.post = true;

		// The delete commits on wd3, the answer is lost, and wd4 is written after — the row a
		// replay would take with it. It stands, because the delete is never sent again.
		const deleting = expect(
			d1.prepare("delete from user where id = ?").bind("wd3").run(),
		).rejects.toThrow("SQLITE_BUSY");
		await deleting;
		await real
			.prepare(
				"insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
			)
			.bind("wd4", "Wren", "wd4@example.com", 0, 0, 0)
			.run();

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
		const gone = await real.prepare("select id from user where id = ?").bind("wd3").first();
		const standing = await real
			.prepare("select id from user where id = ?")
			.bind("wd4")
			.first<{ id: string }>();
		expect(gone).toBeNull();
		expect(standing?.id).toBe("wd4");
	});

	it("an insert never is: a second copy could be a second row", async () => {
		const { database, state } = faulty(real);
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = BUSY_ERROR;

		await expect(
			d1
				.prepare(
					"insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
				)
				.bind("w2", "Wren", "wren2@example.com", 0, 0, 0)
				.run(),
		).rejects.toThrow("SQLITE_BUSY");

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
	});

	it("nor an update that is not constant: applied twice, it is not itself once", async () => {
		const { database, state } = await withUser("w3");
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = BUSY_ERROR;

		await expect(
			d1.prepare("update user set updated_at = updated_at + 1 where id = ?").bind("w3").run(),
		).rejects.toThrow("SQLITE_BUSY");

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
	});

	it("nor for a failure whose text merely carries the token, however it is worded", async () => {
		const { database, state } = faulty(real);
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = "D1_ERROR: no such column: SQLITE_BUSY";

		await expect(
			d1
				.prepare(
					"insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
				)
				.bind("w4", "Wren", "wren4@example.com", 0, 0, 0)
				.run(),
		).rejects.toThrow("no such column");

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
	});

	it("committed once when its busy answer was lost after it ran, never twice", async () => {
		const { database, state } = faulty(real);
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = BUSY_ERROR;
		state.post = true;

		await expect(
			d1
				.prepare(
					"insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
				)
				.bind("w5", "Wren", "wren5@example.com", 0, 0, 0)
				.run(),
		).rejects.toThrow("SQLITE_BUSY");

		expect(state.sent).toHaveLength(1);
		const rows = await d1.prepare("select id from user where id = ?").bind("w5").all();
		expect(rows.results).toHaveLength(1);
	});

	it("and the same loss after an idempotent update still ends in exactly its state", async () => {
		const { database, state } = await withUser("w6");
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = BUSY_ERROR;
		state.post = true;

		// The write commits, its answer is lost, and it is sent again: applying the same
		// constants twice leaves the same row as once, which is the whole ground for retrying.
		await d1
			.prepare("update user set name = ?, updated_at = ? where id = ?")
			.bind("Renn", 7, "w6")
			.run();

		expect(state.sent).toHaveLength(2);
		const row = await d1
			.prepare("select name, updated_at from user where id = ?")
			.bind("w6")
			.first<{ name: string; updated_at: number }>();
		expect(row).toEqual({ name: "Renn", updated_at: 7 });
	});

	it("is given up on after the attempts, and the next write answers", async () => {
		const { database, state } = await withUser("w7");
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = READ_ATTEMPTS;
		state.message = BUSY_ERROR;

		await expect(
			d1.prepare("update user set name = ? where id = ?").bind("Renn", "w7").run(),
		).rejects.toThrow("SQLITE_BUSY");
		expect(state.sent).toHaveLength(READ_ATTEMPTS);

		state.failures = 0;
		await d1.prepare("update user set name = ? where id = ?").bind("Renn", "w7").run();
		const row = await d1
			.prepare("select name from user where id = ?")
			.bind("w7")
			.first<{ name: string }>();
		expect(row?.name).toBe("Renn");
	});

	it("keeps a failing session update from losing the answer better-auth was promised", async () => {
		const { database, state } = faulty(real);
		const { auth, cookie } = await signedUp(database, "busy@example.com");

		// The session is nearly expired, so the read refreshes it: the first statement is the
		// read, the second its update — and only the update is failed, by name.
		const soon = Date.now() + 3600 * 1000;
		await database
			.prepare("update session set expires_at = ?, updated_at = ?")
			.bind(soon, Date.now() - 6 * 24 * 3600 * 1000)
			.run();
		state.sent.length = 0;
		state.failures = 1;
		state.message = BUSY_ERROR;
		state.only = /^\s*update/i;
		const found = await auth.api.getSession({ headers: new Headers({ cookie }) });

		expect(found?.user.email).toBe("busy@example.com");
		const updates = state.sent.filter((query) => /^\s*update/i.test(query));
		expect(updates).toHaveLength(2);
		// The exact state after: the refresh the first answer lost is the one the row holds.
		const user = await database
			.prepare("select id from user where email = ?")
			.bind("busy@example.com")
			.first<{ id: string }>();
		const row = await database
			.prepare("select expires_at from session where user_id = ?")
			.bind(user?.id ?? "")
			.first<{ expires_at: number }>();
		expect(row?.expires_at ?? 0).toBeGreaterThan(soon + 24 * 3600 * 1000);
	});
});

describe("a write that fails any other way", () => {
	it.each([
		["connection lost after it may have run", "D1_ERROR: Network connection lost."],
		[
			"storage reset after it may have run",
			"D1_ERROR: Internal error in D1 DB storage caused object to be reset.",
		],
		["the local commit-token failure", LOCAL],
	])("is thrown at once: %s", async (_what, message) => {
		const { database, state, id } = await withUserForOtherFailures();
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = message;

		await expect(
			d1.prepare("update user set name = ? where id = ?").bind("Renn", id).run(),
		).rejects.toThrow(message);

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
	});

	let otherFailures = 0;
	async function withUserForOtherFailures() {
		const { database, state } = faulty(real);
		otherFailures += 1;
		const id = `w8-${otherFailures}`;
		await database
			.prepare(
				"insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
			)
			.bind(id, "Wren", `${id}@example.com`, 0, 0, 0)
			.run();
		state.sent.length = 0;
		return { database, state, id };
	}

	it("even a constant update, whose answer the commit-token failure lost after it ran", async () => {
		const { database, state, id } = await withUserForOtherFailures();
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = LOCAL;
		state.post = true;

		await expect(
			d1.prepare("update user set name = ?, updated_at = ? where id = ?").bind("Renn", 9, id).run(),
		).rejects.toThrow(LOCAL);

		expect(state.sent).toHaveLength(1);
		expect(warned).not.toHaveBeenCalled();
	});
});

describe("statements never sent again", () => {
	it("a text of several statements is sent once, even when busy", async () => {
		const { database, state } = faulty(real);
		const d1 = retryingReads(database, { random: () => 0 });
		state.failures = 1;
		state.message = "D1_ERROR, SQLITE_BUSY";

		await expect(d1.prepare("select 1; select 2").all()).rejects.toThrow("SQLITE_BUSY");
		expect(state.sent).toHaveLength(1);
	});
});

describe("idempotentWrite", () => {
	it.each([
		["a constant update", "update user set name = ?, updated_at = ? where id = ?", true],
		[
			"a quoted constant update",
			'update "session" set "expires_at" = ? where "session"."token" = ? returning "id"',
			true,
		],
		["a literal update", "update user set name = 'x', updated_at = 3 where id = 1", true],
		["a delete", "delete from session where token = ?", false],
		["an insert", "insert into user (id) values (?)", false],
		["an insert or replace", "insert or replace into user (id) values (?)", false],
		["a counting update", "update user set updated_at = updated_at + 1 where id = ?", false],
		["a calling update", "update user set updated_at = datetime('now') where id = ?", false],
		["a column-copying update", "update user set name = email where id = ?", false],
		["a limited delete", "delete from session where token = ? limit 1", false],
		["an ordered delete", "delete from session order by token", false],
		["two statements", "update user set name = ? where id = ?; update user set name = ?", false],
		["a keyword inside a string", "update user set name = 'where limit' where id = ?", true],
		["a select", "select 1", false],
	])("%s", async (_what, query, expected) => {
		expect(idempotentWrite(query)).toBe(expected);
	});
});
