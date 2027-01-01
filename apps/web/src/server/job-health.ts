import { type Database, schema } from "./db";

/** The daily cron's steps, and the demo's, which runs with them. */
export const CRON_JOBS = ["erasures", "pruning", "workspace-deletions", "moves"] as const;
const DEMO_JOB = "demo-cleanup";
/** One entry for every workspace's registry: written only when a step of an alarm fails. */
export const ALARM_JOB = "registry-alarms";

export type CronJob = (typeof CRON_JOBS)[number] | typeof DEMO_JOB;

const MINUTE = 60_000;
/** The cron runs daily, and every ten minutes on the demo (`wrangler.jsonc`). */
const DAILY = 24 * 60;
const DEMO_INTERVAL = 10;
/** A step of an alarm that keeps failing says so again this often (`ALARM_STEP_RETRY_MS`). */
const ALARM_INTERVAL = 5;
/** Late is more than twice a job's own interval and this. */
const SLACK = 15;

export interface JobHealth {
	name: string;
	ageMinutes: number;
	state: "ok" | "late" | "failed";
}

export async function recordJob(
	db: Database,
	name: CronJob | typeof ALARM_JOB,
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
		const late = ageMinutes > 2 * interval + SLACK;
		return { name, ageMinutes, state: !row.ok ? "failed" : late ? "late" : "ok" };
	});
	// No news is good news here: the row is a failure, and it passes once none has been told lately.
	const alarm = rows.get(ALARM_JOB);
	const failing = alarm !== undefined && age(alarm.ranAt) <= 2 * ALARM_INTERVAL + SLACK;
	jobs.push({
		name: ALARM_JOB,
		ageMinutes: failing ? age(alarm.ranAt) : 0,
		state: failing ? "failed" : "ok",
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
