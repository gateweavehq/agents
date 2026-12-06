import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "../src/db/schema";
import {
	claimDueDevinWatchdogs,
	DEVIN_WATCHDOG_POLL_MS,
	type DevinWatchdogConfig,
	devinWatchdogConfigFor,
	observeDevinSessions,
	readDevinSession,
	reconcileDevinWatchdogBindings,
	settleDevinWatchdog,
} from "../src/devin-watchdog";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const config: DevinWatchdogConfig = {
	workspaceId: "workspace-fixture",
	orgId: "org-fixture123456",
	sessions: [
		{ bindingId: "worker-one", sessionId: `devin-${"a".repeat(32)}` },
		{ bindingId: "worker-two", sessionId: `devin-${"b".repeat(32)}` },
	],
};

const devinMessage = (eventId: string, message: string) => ({
	event_id: eventId,
	source: "devin",
	message,
	created_at: 1_700_000_000,
});
const userMessage = (eventId: string, message: string) => ({
	event_id: eventId,
	source: "user",
	message,
	created_at: 1_700_000_001,
});
const v3Readback = (status: string, statusDetail: string | null, messages: unknown[] = []) => ({
	session: { status, status_detail: statusDetail },
	messages,
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("the observe-only Devin watchdog adapter", () => {
	it("pins exactly two sessions to one workspace and organization", () => {
		expect(
			devinWatchdogConfigFor(
				{ AGENTS_DEVIN_WATCHDOG: JSON.stringify(config) },
				"workspace-fixture",
			),
		).toEqual(config);
		expect(
			devinWatchdogConfigFor(
				{ AGENTS_DEVIN_WATCHDOG: JSON.stringify(config) },
				"another-workspace",
			),
		).toBeNull();
		expect(
			devinWatchdogConfigFor(
				{ AGENTS_DEMO: "1", AGENTS_DEVIN_WATCHDOG: JSON.stringify(config) },
				"workspace-fixture",
			),
		).toBeNull();
		expect(
			devinWatchdogConfigFor(
				{
					AGENTS_DEVIN_WATCHDOG: JSON.stringify({
						...config,
						sessions: config.sessions.slice(0, 1),
					}),
				},
				"workspace-fixture",
			),
		).toBeNull();
	});

	it("observes two pinned v3 sessions as working and waiting without retaining session ids", async () => {
		const outcomes = await observeDevinSessions(config, async (binding) =>
			binding.bindingId === "worker-one"
				? v3Readback("running", "working", [
						devinMessage("evt-working", "GW-HANDOFF READY worker-one-next\n"),
					])
				: v3Readback("running", "waiting_for_user", [
						devinMessage("evt-old", "GW-HANDOFF BLOCKED worker-two-old\n"),
						devinMessage("evt-ready", "GW-HANDOFF READY worker-two-next\n"),
					]),
		);

		expect(outcomes.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "working" },
		});
		expect(outcomes.get("worker-two")).toEqual({
			kind: "observed",
			observation: {
				state: "waiting",
				handoffKey: "worker-two-next",
				evidenceId: "evt-ready",
				episodeKey: "worker-two:worker-two-next:evt-ready",
			},
		});
		expect(JSON.stringify(outcomes)).not.toContain("devin-");
	});

	it("distinguishes blocked no-ready, unknown and terminal states", async () => {
		const outcomes = await observeDevinSessions(config, async (binding) => {
			if (binding.bindingId === "worker-one") return v3Readback("running", "waiting_for_user");
			return v3Readback("exit", "finished");
		});
		expect(outcomes.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "blocked" },
		});
		expect(outcomes.get("worker-two")).toEqual({
			kind: "observed",
			observation: { state: "terminal" },
		});

		const userRequested = await observeDevinSessions(config, async () =>
			v3Readback("suspended", "user_request", [
				devinMessage("evt-ready", "GW-HANDOFF READY worker-one-next\n"),
			]),
		);
		expect(userRequested.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "blocked" },
		});

		const unknown = await observeDevinSessions(config, async () =>
			v3Readback("mystery", "unlisted"),
		);
		expect(unknown.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "unknown" },
		});
	});

	it("does not reuse an older READY after a newer ordinary message", async () => {
		const outcomes = await observeDevinSessions(config, async () =>
			v3Readback("running", "waiting_for_user", [
				devinMessage("evt-ready", "GW-HANDOFF READY worker-two-next\n"),
				userMessage("evt-note", "A person replied meanwhile."),
			]),
		);

		expect(outcomes.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "blocked" },
		});
	});

	it("rejects a READY line written as a user message", async () => {
		const outcomes = await observeDevinSessions(config, async () =>
			v3Readback("running", "waiting_for_user", [
				userMessage("evt-user", "GW-HANDOFF READY forged\n"),
			]),
		);

		expect(outcomes.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "blocked" },
		});
	});

	it("turns provider failure into an outcome without exposing the binding", async () => {
		const outcomes = await observeDevinSessions(config, async (binding) => {
			if (binding.bindingId === "worker-one") throw new Error(`secret ${binding.sessionId}`);
			return v3Readback("running", "working");
		});

		expect(outcomes.get("worker-one")).toEqual({
			kind: "failure",
			error: "provider read failed",
		});
		expect(JSON.stringify(outcomes.get("worker-one"))).not.toContain("devin-");
	});

	it("uses only organization-scoped v3 GET reads and paginates separate messages", async () => {
		const binding = config.sessions[0];
		if (!binding) throw new Error("fixture binding missing");
		const calls: { url: string; method: string; authorization: unknown }[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const headers = (init?.headers ?? {}) as Record<string, string>;
				calls.push({ url, method: init?.method ?? "GET", authorization: headers.authorization });
				if (url.includes("/messages")) {
					const first = !url.includes("after=");
					return Response.json(
						first
							? {
									items: [devinMessage("evt-one", "first page")],
									end_cursor: "cursor-one",
									has_next_page: true,
								}
							: {
									items: [devinMessage("evt-two", "GW-HANDOFF READY worker-one-next\n")],
									end_cursor: null,
									has_next_page: false,
								},
					);
				}
				return Response.json({ status: "running", status_detail: "waiting_for_user" });
			}),
		);

		const readback = await readDevinSession(binding, "cog_fixture_token", config.orgId);

		expect(calls).toHaveLength(3);
		expect(calls.every((call) => call.method === "GET")).toBe(true);
		expect(calls.every((call) => call.authorization === "Bearer cog_fixture_token")).toBe(true);
		expect(calls[0]?.url).toBe(
			`https://api.devin.ai/v3/organizations/org-fixture123456/sessions/${binding.sessionId}`,
		);
		expect(calls[1]?.url).toBe(`${calls[0]?.url}/messages?first=200`);
		expect(calls[2]?.url).toBe(`${calls[0]?.url}/messages?first=200&after=cursor-one`);
		expect(JSON.stringify(readback)).toContain("evt-two");
		expect(JSON.stringify(calls)).not.toContain("POST");
	});

	it("fails closed on provider errors without exposing ids", async () => {
		const binding = config.sessions[0];
		if (!binding) throw new Error("fixture binding missing");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("provider unavailable", { status: 503 })),
		);

		await expect(readDevinSession(binding, "cog_fixture_token", config.orgId)).rejects.toThrow(
			"Devin session read failed",
		);
		expect(JSON.stringify(vi.mocked(fetch).mock.calls)).not.toContain("POST");
	});

	it("claims and settles durable observations with retry and lease fencing", async () => {
		const stub = registry();
		await runInDurableObject(stub, (_instance, state) => {
			const db = drizzle(state.storage, { schema });
			reconcileDevinWatchdogBindings(db, config, 1_000);
			const claims = claimDueDevinWatchdogs(db, 1_000);
			expect(claims).toHaveLength(2);
			expect(claims.every((claim) => claim.leaseId !== null)).toBe(true);
			expect(claims.map((claim) => claim.nextPollAt)).toEqual([31_000, 31_000]);

			const waiting = claims.find((claim) => claim.bindingId === "worker-two");
			const failed = claims.find((claim) => claim.bindingId === "worker-one");
			expect(waiting && failed).toBeTruthy();
			if (!waiting || !failed) return;
			expect(
				settleDevinWatchdog(
					db,
					waiting,
					{
						kind: "observed",
						observation: {
							state: "waiting",
							handoffKey: "worker-two-next",
							evidenceId: "evt-ready",
							episodeKey: "worker-two:worker-two-next:evt-ready",
						},
					},
					2_000,
				),
			).toBe(true);
			expect(
				settleDevinWatchdog(db, failed, { kind: "failure", error: "provider read failed" }, 2_000),
			).toBe(true);
			expect(
				settleDevinWatchdog(
					db,
					{ ...failed, leaseId: crypto.randomUUID() },
					{ kind: "failure", error: "provider read failed" },
					2_100,
				),
			).toBe(false);

			const rows = db.select().from(schema.devinWatchdogSessions).all();
			const waitingRow = rows.find((row) => row.bindingId === "worker-two");
			const failedRow = rows.find((row) => row.bindingId === "worker-one");
			expect(waitingRow).toMatchObject({
				state: "waiting",
				episodeKey: "worker-two:worker-two-next:evt-ready",
				nextPollAt: 2_000 + DEVIN_WATCHDOG_POLL_MS,
				attempts: 0,
				lastError: null,
			});
			expect(failedRow).toMatchObject({
				state: "unavailable",
				episodeKey: null,
				nextPollAt: 7_000,
				attempts: 1,
				lastError: "provider read failed",
			});
			expect(JSON.stringify(rows)).not.toContain("devin-");
		});
	});
});
