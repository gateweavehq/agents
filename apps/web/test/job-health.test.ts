import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAgents } from "./agents-worker";

const origin = "https://agents.test";
const DAY = 24 * 60 * 60_000;

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin);
});

afterAll(async () => {
	await agents?.dispose();
});

interface Health {
	ok: boolean;
	jobs: { name: string; ageMinutes: number; state: string }[];
}

async function health() {
	const response = await agents.fetch(`${origin}/health/jobs`);
	return { response, body: (await response.json()) as Health };
}

const states = (body: Health) => Object.fromEntries(body.jobs.map((job) => [job.name, job.state]));
const run = (sql: string, ...values: (string | number)[]) =>
	agents.db
		.prepare(sql)
		.bind(...values)
		.run();
const OK = {
	erasures: "ok",
	pruning: "ok",
	"workspace-deletions": "ok",
	moves: "ok",
	"account-mail": "ok",
	"registry-alarms": "ok",
};

describe("GET /health/jobs", () => {
	it("answers anyone with names, ages and states, cached for a minute", async () => {
		const { response, body } = await health();
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("public, max-age=60");
		expect(response.headers.getSetCookie()).toEqual([]);
		expect(body.ok).toBe(true);
		expect(states(body)).toEqual(OK);
		for (const job of body.jobs)
			expect(Object.keys(job).sort()).toEqual(["ageMinutes", "name", "state"]);
	});

	it("says which job is late, and that a registry's alarm failed lately", async () => {
		await run("UPDATE job_run SET ran_at = ? WHERE name = 'moves'", Date.now() - 3 * DAY);
		await run(
			"INSERT INTO alarm_note (workspace_id, step, failed_at) VALUES ('workspace', 'scans', ?)",
			Date.now(),
		);
		const { response, body } = await health();
		expect(response.status).toBe(503);
		expect(states(body)).toEqual({ ...OK, moves: "late", "registry-alarms": "failed" });
		await run("DELETE FROM alarm_note");
		await agents.runScheduled();
		expect(states((await health()).body)).toEqual(OK);
	});

	it("says that account mail was refused lately", async () => {
		const note = (at: number) =>
			run("INSERT OR REPLACE INTO job_run (name, ran_at, ok) VALUES ('account-mail', ?, 0)", at);
		await note(Date.now());
		const { response, body } = await health();
		expect(response.status).toBe(503);
		expect(states(body)).toEqual({ ...OK, "account-mail": "failed" });
		// After a day with nothing new it is no longer news.
		await note(Date.now() - 2 * DAY);
		expect((await health()).response.status).toBe(200);
		await run("DELETE FROM job_run WHERE name = 'account-mail'");
	});

	it("runs the steps after one that throws, and says which failed", async () => {
		await run(
			"INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES ('old', 'old', 'a code', 0, 0, 0)",
		);
		await run("UPDATE job_run SET ran_at = 0");
		await run("ALTER TABLE pending_erasure RENAME TO pending_erasure_away");
		// One prune that throws holds up no other either.
		await run("ALTER TABLE session RENAME TO session_away");
		await agents.runScheduled();
		await run("ALTER TABLE pending_erasure_away RENAME TO pending_erasure");
		await run("ALTER TABLE session_away RENAME TO session");
		const { response, body } = await health();
		expect(response.status).toBe(503);
		expect(states(body)).toEqual({ ...OK, erasures: "failed", pruning: "failed" });
		expect(await agents.db.prepare("SELECT id FROM verification").first()).toBeNull();
	});

	it("answers 503 with no jobs when the database cannot be read", async () => {
		await run("ALTER TABLE job_run RENAME TO job_run_away");
		const { response, body } = await health();
		await run("ALTER TABLE job_run_away RENAME TO job_run");
		expect(response.status).toBe(503);
		expect(body).toEqual({ ok: false, jobs: [] });
	});
});
