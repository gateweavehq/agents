import { and, eq, gt } from "drizzle-orm";
import { type Database, schema } from "./db";

/** The daily cron's steps, and the demo's, which runs with them. */
export const CRON_JOBS = ["erasures", "pruning", "workspace-deletions", "moves"] as const;
const DEMO_JOB = "demo-cleanup";
/** One entry for every workspace's registry: `failed` while any has a note in `alarm_note`. */
export const ALARM_JOB = "registry-alarms";

/** `failed` from a send Email Service refused until one goes out again, for a day at most. */
export const MAIL_JOB = "account-mail";

export type CronJob = (typeof CRON_JOBS)[number] | typeof DEMO_JOB;

const MINUTE = 60_000;
/** The cron runs daily, and every ten minutes on the demo (`wrangler.jsonc`). */
const DAILY = 24 * 60;
const DEMO_INTERVAL = 10;
/** The demo's cron is late after twice its interval and this. */
const SLACK = 15;
/**
 * A daily job is late after its interval and this, so that a failed run that could not be written
 * does not read as the run before it for another day.
 */
const DAILY_SLACK = 60;
/** A step is noted from this many failures in a row, so that a passing fault turns nothing red. */
const FAILURES_NOTED = 2;
/**
 * A note nothing has renewed in this long is dropped: a weekly schedule renews its own, and a step
 * with nothing left to do would otherwise show for ever.
 */
const NOTE_KEPT_MS = 8 * DAILY * MINUTE;

export interface JobHealth {
	name: string;
	ageMinutes: number;
	state: "ok" | "late" | "failed";
}

export async function recordJob(
	db: Database,
	name: CronJob,
	ok: boolean,
	now = Date.now(),
): Promise<void> {
	await db
		.insert(schema.jobRun)
		.values({ name, ranAt: now, ok })
		.onConflictDoUpdate({ target: schema.jobRun.name, set: { ranAt: now, ok } })
		.run();
}

/**
 * Runs one step of the cron, so that one that throws holds up none after it, and records how it
 * went. False when it failed.
 */
export async function runJob(
	db: Database,
	name: CronJob,
	work: () => Promise<unknown>,
): Promise<boolean> {
	let ok = true;
	try {
		await work();
	} catch (error) {
		ok = false;
		console.error(`cron: ${name} failed`, error);
	}
	try {
		await recordJob(db, name, ok);
	} catch (error) {
		console.error(`cron: the run of ${name} was not recorded`, error);
	}
	return ok;
}

/** Notes that a mail went out or was refused. One that went out writes only after a failure. */
export async function noteMail(db: Database, ok: boolean, now = Date.now()): Promise<void> {
	const { jobRun } = schema;
	if (ok) {
		await db
			.update(jobRun)
			.set({ ok, ranAt: now })
			.where(and(eq(jobRun.name, MAIL_JOB), eq(jobRun.ok, false)))
			.run();
		return;
	}
	await db
		.insert(jobRun)
		.values({ name: MAIL_JOB, ranAt: now, ok })
		.onConflictDoUpdate({ target: jobRun.name, set: { ranAt: now, ok } })
		.run();
}

/** Notes a step of a workspace's alarm that failed `inARow` times. */
export async function noteAlarmStep(
	db: Database,
	workspaceId: string,
	step: string,
	inARow: number,
	now = Date.now(),
): Promise<void> {
	if (inARow < FAILURES_NOTED) return;
	await db
		.insert(schema.alarmNote)
		.values({ workspaceId, step, failedAt: now })
		.onConflictDoUpdate({
			target: [schema.alarmNote.workspaceId, schema.alarmNote.step],
			set: { failedAt: now },
		})
		.run();
}

/** Takes away the note of a step that works again. */
export async function clearAlarmStep(
	db: Database,
	workspaceId: string,
	step: string,
	inARow: number,
): Promise<void> {
	// A step that never reached the mark has no note, and costs no write.
	if (inARow < FAILURES_NOTED) return;
	const { alarmNote } = schema;
	await db
		.delete(alarmNote)
		.where(and(eq(alarmNote.workspaceId, workspaceId), eq(alarmNote.step, step)))
		.run();
}

export async function readJobHealth(
	db: Database,
	demo: boolean,
	now = Date.now(),
): Promise<JobHealth[]> {
	const rows = new Map(
		(await db.select().from(schema.jobRun).all()).map((row) => [row.name, row] as const),
	);
	const age = (at: number) => Math.max(0, Math.floor((now - at) / MINUTE));
	const interval = demo ? DEMO_INTERVAL : DAILY;
	const names: CronJob[] = demo ? [DEMO_JOB, ...CRON_JOBS] : [...CRON_JOBS];
	const jobs = names.map((name): JobHealth => {
		const row = rows.get(name);
		if (!row) return { name, ageMinutes: 0, state: "late" };
		const ageMinutes = age(row.ranAt);
		const late = ageMinutes > (demo ? 2 * interval + SLACK : interval + DAILY_SLACK);
		return { name, ageMinutes, state: !row.ok ? "failed" : late ? "late" : "ok" };
	});
	const mail = rows.get(MAIL_JOB);
	const refused = mail && !mail.ok && age(mail.ranAt) < DAILY ? mail : undefined;
	jobs.push({
		name: MAIL_JOB,
		ageMinutes: refused ? age(refused.ranAt) : 0,
		state: refused ? "failed" : "ok",
	});
	// No news is good news here: a note is a failure, and it goes once the step works again.
	const notes = await db
		.select({ failedAt: schema.alarmNote.failedAt })
		.from(schema.alarmNote)
		.where(gt(schema.alarmNote.failedAt, now - NOTE_KEPT_MS))
		.all();
	const latest = notes.length > 0 ? Math.max(...notes.map((note) => note.failedAt)) : null;
	jobs.push({
		name: ALARM_JOB,
		ageMinutes: latest === null ? 0 : age(latest),
		state: latest === null ? "ok" : "failed",
	});
	return jobs;
}

/** `GET /health/jobs`: public, read only, for a watcher outside. Names and ages, nothing else. */
export async function jobHealthResponse(
	request: Request,
	db: Database | null,
	demo: boolean,
): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
	}
	let jobs: JobHealth[] = [];
	let ok = false;
	try {
		if (db) {
			jobs = await readJobHealth(db, demo);
			ok = jobs.every((job) => job.state === "ok");
		}
	} catch (error) {
		console.error("health: the jobs could not be read", error);
	}
	return Response.json(
		{ ok, jobs },
		{ status: ok ? 200 : 503, headers: { "cache-control": "public, max-age=60" } },
	);
}
