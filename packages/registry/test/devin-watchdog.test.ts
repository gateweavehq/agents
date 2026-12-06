import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "../src/db/schema";
import {
	catchUpDevinMessages,
	claimDueDevinWatchdogs,
	DEVIN_WATCHDOG_POLL_MS,
	type DevinMessagePage,
	type DevinWatchdogConfig,
	type DevinWatchdogScanResult,
	type DevinWatchdogScanState,
	devinWatchdogActiveConfigFor,
	devinWatchdogConfigFor,
	devinWatchdogScanState,
	nextDevinWatchdogAt,
	observationForDevinScan,
	observeDevinWorker,
	readDevinSessionDetails,
	readDevinSessionMessagesPage,
	readDevinWatchdogLanes,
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

const firstBinding = () => {
	const binding = config.sessions[0];
	if (!binding) throw new Error("fixture binding missing");
	return binding;
};
const details = (status: string, statusDetail: string | null) => ({
	status,
	status_detail: statusDetail,
});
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
const page = (
	items: unknown[],
	endCursor: string | null,
	hasNextPage: boolean,
): DevinMessagePage => ({ items: items as DevinMessagePage["items"], endCursor, hasNextPage });
const scanState = (scan: {
	messageCursor: string | null;
	messageScanComplete: boolean;
	scanHandoffKey: string | null;
	scanEvidenceId: string | null;
	scanRevokedEvidenceId: string | null;
}): DevinWatchdogScanState => ({
	messageCursor: scan.messageCursor,
	messageScanComplete: scan.messageScanComplete,
	scanHandoffKey: scan.scanHandoffKey,
	scanEvidenceId: scan.scanEvidenceId,
	scanRevokedEvidenceId: scan.scanRevokedEvidenceId,
});

function paginatedMessages(messagePages: unknown[][]) {
	const pages = messagePages.map((items, index) =>
		page(items, `cursor-${index}`, index !== messagePages.length - 1),
	);
	const afters: (string | null)[] = [];
	const readPage = async (after: string | null) => {
		afters.push(after);
		const index = after === null ? 0 : Number(after.replace("cursor-", "")) + 1;
		const found = pages[index];
		if (!found) throw new Error(`unexpected cursor ${after}`);
		return found;
	};
	return { readPage, afters };
}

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

	it("skips message reads for repeated working, terminal, blocked and unknown states", async () => {
		const binding = firstBinding();
		for (const [status, detail, expected] of [
			["running", "working", "working"],
			["exit", "finished", "terminal"],
			["suspended", "user_request", "blocked"],
			["mystery", "unlisted", "unknown"],
		] as const) {
			let messageReads = 0;
			for (let repeat = 0; repeat < 2; repeat++) {
				const poll = await observeDevinWorker(
					binding,
					null,
					async () => details(status, detail),
					async () => {
						messageReads += 1;
						throw new Error("messages must not be read");
					},
				);
				expect(poll.observation).toEqual({ state: expected });
				expect(poll.scan).toMatchObject({ scanHandoffKey: null, scanEvidenceId: null });
			}
			expect(messageReads).toBe(0);
		}
	});

	it("does not touch messages when the session details read fails", async () => {
		let messageReads = 0;
		await expect(
			observeDevinWorker(
				firstBinding(),
				null,
				async () => {
					throw new Error("provider unavailable");
				},
				async () => {
					messageReads += 1;
					return page([], null, false);
				},
			),
		).rejects.toThrow("provider unavailable");
		expect(messageReads).toBe(0);
	});

	it("does not reuse READY after a working transition with unchanged history", async () => {
		const binding = firstBinding();
		const approved: DevinWatchdogScanState = {
			messageCursor: "cursor-final",
			messageScanComplete: true,
			scanHandoffKey: "worker-one-next",
			scanEvidenceId: "evt-final-ready",
			scanRevokedEvidenceId: null,
		};
		const working = await observeDevinWorker(
			binding,
			approved,
			async () => details("running", "working"),
			async () => {
				throw new Error("messages must not be read while working");
			},
		);

		expect(working.observation).toEqual({ state: "working" });
		expect(working.scan).toEqual({
			messageCursor: "cursor-final",
			messageScanComplete: true,
			scanHandoffKey: null,
			scanEvidenceId: null,
			scanRevokedEvidenceId: "evt-final-ready",
		});

		let messageReads = 0;
		const waiting = await observeDevinWorker(
			binding,
			working.scan ?? null,
			async () => details("running", "waiting_for_user"),
			async (after) => {
				messageReads += 1;
				expect(after).toBe("cursor-final");
				return page([], "cursor-final", false);
			},
		);

		expect(messageReads).toBe(1);
		expect(waiting.observation).toEqual({ state: "waiting_no_ready" });
		expect(waiting.scan).toMatchObject({
			messageCursor: "cursor-final",
			messageScanComplete: true,
			scanHandoffKey: null,
			scanEvidenceId: null,
		});
	});

	it("rejects replayed revoked READY from a terminal null cursor and accepts fresh evidence", async () => {
		const binding = firstBinding();
		const readyA = devinMessage("evt-ready-a", "GW-HANDOFF READY worker-one-next\n");
		const readyB = devinMessage("evt-ready-b", "GW-HANDOFF READY worker-one-fresh\n");
		const initial = await catchUpDevinMessages(null, binding, async () =>
			page([readyA], null, false),
		);
		expect(initial).toMatchObject({
			messageCursor: null,
			messageScanComplete: true,
			scanHandoffKey: "worker-one-next",
			scanEvidenceId: "evt-ready-a",
			scanRevokedEvidenceId: null,
		});

		const working = await observeDevinWorker(
			binding,
			scanState(initial),
			async () => details("running", "working"),
			async () => {
				throw new Error("messages must not be read while working");
			},
		);
		expect(working.scan).toMatchObject({
			messageCursor: null,
			scanHandoffKey: null,
			scanEvidenceId: null,
			scanRevokedEvidenceId: "evt-ready-a",
		});

		const replay = await observeDevinWorker(
			binding,
			working.scan ?? null,
			async () => details("running", "waiting_for_user"),
			async (after) => {
				expect(after).toBeNull();
				return page([readyA], null, false);
			},
		);
		expect(replay.observation).toEqual({ state: "waiting_no_ready" });
		expect(replay.scan).toMatchObject({
			messageCursor: null,
			messageScanComplete: true,
			scanHandoffKey: null,
			scanEvidenceId: null,
			scanRevokedEvidenceId: "evt-ready-a",
		});

		const fresh = await observeDevinWorker(
			binding,
			replay.scan ?? null,
			async () => details("running", "waiting_for_user"),
			async (after) => {
				expect(after).toBeNull();
				return page([readyA, readyB], null, false);
			},
		);
		expect(fresh.observation).toEqual({
			state: "waiting",
			handoffKey: "worker-one-fresh",
			evidenceId: "evt-ready-b",
			episodeKey: "worker-one:worker-one-fresh:evt-ready-b",
		});
		expect(fresh.scan).toMatchObject({
			messageCursor: null,
			scanHandoffKey: "worker-one-fresh",
			scanEvidenceId: "evt-ready-b",
			scanRevokedEvidenceId: "evt-ready-a",
		});

		const reworked = await observeDevinWorker(
			binding,
			fresh.scan ?? null,
			async () => details("running", "working"),
			async () => {
				throw new Error("messages must not be read while working");
			},
		);
		expect(reworked.scan).toMatchObject({ scanRevokedEvidenceId: "evt-ready-b" });
		const secondReplay = await observeDevinWorker(
			binding,
			reworked.scan ?? null,
			async () => details("running", "waiting_for_user"),
			async () => page([readyA, readyB], null, false),
		);
		expect(secondReplay.observation).toEqual({ state: "waiting_no_ready" });
	});

	it("invalidates stale READY when the newest message row is malformed", async () => {
		const binding = firstBinding();
		const approved: DevinWatchdogScanState = {
			messageCursor: "cursor-before-malformed",
			messageScanComplete: true,
			scanHandoffKey: "worker-one-next",
			scanEvidenceId: "evt-final-ready",
			scanRevokedEvidenceId: null,
		};
		const malformed = {
			event_id: "evt-null-message",
			source: "user",
			message: null,
			created_at: 1_700_000_002,
		};

		const result = await catchUpDevinMessages(approved, binding, async () =>
			page([malformed], "cursor-malformed", false),
		);

		expect(result).toMatchObject({
			messageCursor: "cursor-malformed",
			messageScanComplete: true,
			scanHandoffKey: null,
			scanEvidenceId: null,
			scanRevokedEvidenceId: "evt-final-ready",
		});
		expect(
			observationForDevinScan({ state: "waiting-candidate" }, scanState(result), binding),
		).toEqual({ state: "waiting_no_ready" });
	});

	it("uses only verified status and detail pairs for waiting readiness", async () => {
		const binding = firstBinding();
		for (const [status, detail] of [
			["running", "waiting_for_user"],
			["suspended", "inactivity"],
		] as const) {
			let messageReads = 0;
			const poll = await observeDevinWorker(
				binding,
				null,
				async () => details(status, detail),
				async () => {
					messageReads += 1;
					return page([], "cursor-empty", false);
				},
			);
			expect(poll.observation).toEqual({ state: "waiting_no_ready" });
			expect(messageReads).toBe(1);
		}

		for (const [status, detail, expected] of [
			["running", "inactivity", "working"],
			["suspended", "waiting_for_user", "unknown"],
		] as const) {
			let messageReads = 0;
			const poll = await observeDevinWorker(
				binding,
				null,
				async () => details(status, detail),
				async () => {
					messageReads += 1;
					throw new Error("unverified waiting pair must not read messages");
				},
			);
			expect(poll.observation).toEqual({ state: expected });
			expect(messageReads).toBe(0);
		}
	});

	it("requires a provider token for activation and unschedules rows when it is removed", async () => {
		const setting = JSON.stringify(config);
		const activeEnv = {
			AGENTS_DEVIN_WATCHDOG: setting,
			AGENTS_DEVIN_WATCHDOG_TOKEN: "cog_fixture_token",
		};
		const inactiveEnv = { AGENTS_DEVIN_WATCHDOG: setting };
		expect(devinWatchdogActiveConfigFor(activeEnv, "workspace-fixture")).toEqual(config);
		expect(devinWatchdogActiveConfigFor(inactiveEnv, "workspace-fixture")).toBeNull();

		const stub = registry();
		await runInDurableObject(stub, (_instance, state) => {
			const db = drizzle(state.storage, { schema });
			expect(readDevinWatchdogLanes(db, config, false)).toEqual([
				{
					alias: "worker-one",
					state: "pending",
					lastPollAt: null,
					lastOutcome: "disabled",
					nextPollAt: null,
				},
				{
					alias: "worker-two",
					state: "pending",
					lastPollAt: null,
					lastOutcome: "disabled",
					nextPollAt: null,
				},
			]);
			reconcileDevinWatchdogBindings(
				db,
				devinWatchdogActiveConfigFor(activeEnv, "workspace-fixture"),
				1_000,
			);
			expect(nextDevinWatchdogAt(db)).toBe(1_000);
			const claims = claimDueDevinWatchdogs(db, 1_000);
			const readyClaim = claims.find((claim) => claim.bindingId === "worker-two");
			const disabledClaim = claims.find((claim) => claim.bindingId === "worker-one");
			expect(readyClaim && disabledClaim).toBeTruthy();
			if (!readyClaim || !disabledClaim) return;
			expect(
				settleDevinWatchdog(
					db,
					disabledClaim,
					{ kind: "disabled", error: "watchdog unconfigured" },
					1_500,
				),
			).toBe(true);
			expect(
				db
					.select()
					.from(schema.devinWatchdogSessions)
					.all()
					.find((row) => row.bindingId === "worker-one"),
			).toMatchObject({ state: "unavailable", nextPollAt: null, scanHandoffKey: null });
			settleDevinWatchdog(
				db,
				readyClaim,
				{
					kind: "observed",
					observation: {
						state: "waiting",
						handoffKey: "worker-two-next",
						evidenceId: "evt-ready",
						episodeKey: "worker-two:worker-two-next:evt-ready",
					},
					scan: {
						messageCursor: "cursor-final",
						messageScanComplete: true,
						scanHandoffKey: "worker-two-next",
						scanEvidenceId: "evt-ready",
						scanRevokedEvidenceId: null,
					},
				},
				1_500,
			);

			reconcileDevinWatchdogBindings(
				db,
				devinWatchdogActiveConfigFor(inactiveEnv, "workspace-fixture"),
				2_000,
			);
			const rows = db.select().from(schema.devinWatchdogSessions).all();
			expect(rows).toHaveLength(2);
			expect(
				rows.every(
					(row) =>
						row.state === "unavailable" &&
						row.nextPollAt === null &&
						row.leaseId === null &&
						row.handoffKey === null &&
						row.scanHandoffKey === null,
				),
			).toBe(true);
			expect(rows.find((row) => row.bindingId === "worker-two")).toMatchObject({
				scanRevokedEvidenceId: "evt-ready",
			});
			const removed = readDevinWatchdogLanes(db, config);
			expect(removed).toEqual([
				{
					alias: "worker-one",
					state: "unavailable",
					lastPollAt: null,
					lastOutcome: "disabled",
					nextPollAt: null,
				},
				{
					alias: "worker-two",
					state: "unavailable",
					lastPollAt: 1_500,
					lastOutcome: "observed",
					nextPollAt: null,
				},
			]);
			expect(nextDevinWatchdogAt(db)).toBeNull();
			expect(claimDueDevinWatchdogs(db, 3_000)).toHaveLength(0);

			reconcileDevinWatchdogBindings(
				db,
				devinWatchdogActiveConfigFor(activeEnv, "workspace-fixture"),
				2_500,
			);
			expect(readDevinWatchdogLanes(db, config)).toEqual([
				{ ...removed[0], lastOutcome: "pending", nextPollAt: 2_500 },
				{ ...removed[1], nextPollAt: 2_500 },
			]);
			reconcileDevinWatchdogBindings(
				db,
				devinWatchdogActiveConfigFor(activeEnv, "workspace-fixture"),
				3_000,
			);
			expect(readDevinWatchdogLanes(db, config)).toEqual([
				{ ...removed[0], lastOutcome: "pending", nextPollAt: 2_500 },
				{ ...removed[1], nextPollAt: 2_500 },
			]);
		});
	});

	it("bounds initial catch-up and never reports READY before the newest state is verified", async () => {
		const binding = firstBinding();
		const { readPage, afters } = paginatedMessages([
			[devinMessage("evt-ready-old", "GW-HANDOFF READY worker-one-next\n")],
			[userMessage("evt-user", "still watching")],
			[devinMessage("evt-note", "ordinary note")],
		]);
		let scan: DevinWatchdogScanState | null = null;
		const readMessages = async (after: string | null) => readPage(after);

		const first = await observeDevinWorker(
			binding,
			scan,
			async () => details("running", "waiting_for_user"),
			readMessages,
		);
		expect(first.observation).toEqual({ state: "waiting_no_ready" });
		expect(first.scan).toMatchObject({
			messageCursor: "cursor-1",
			messageScanComplete: false,
		});
		expect(afters).toEqual([null, "cursor-0"]);

		scan = first.scan ?? null;
		const second = await observeDevinWorker(
			binding,
			scan,
			async () => details("running", "waiting_for_user"),
			readMessages,
		);
		expect(second.observation).toEqual({ state: "waiting_no_ready" });
		expect(second.scan).toMatchObject({
			messageCursor: "cursor-2",
			messageScanComplete: true,
			scanHandoffKey: null,
			scanEvidenceId: null,
		});
		expect(afters).toEqual([null, "cursor-0", "cursor-1"]);
	});

	it("catches up more than 2,000 chronological messages incrementally", async () => {
		const binding = firstBinding();
		const messagePages: unknown[][] = [];
		for (let pageIndex = 0; pageIndex < 11; pageIndex++) {
			const items: unknown[] = [];
			for (let item = 0; item < 200; item++) {
				items.push(devinMessage(`evt-${pageIndex}-${item}`, "ordinary progress"));
			}
			messagePages.push(items);
		}
		if (messagePages[10])
			messagePages[10][199] = devinMessage("evt-final-ready", "GW-HANDOFF READY worker-one-next\n");
		const { readPage, afters } = paginatedMessages(messagePages);

		let scan: DevinWatchdogScanState | null = null;
		let result: DevinWatchdogScanResult;
		do {
			result = await catchUpDevinMessages(scan, binding, readPage);
			scan = scanState(result);
		} while (!result.messageScanComplete);

		expect(afters).toEqual([
			null,
			"cursor-0",
			"cursor-1",
			"cursor-2",
			"cursor-3",
			"cursor-4",
			"cursor-5",
			"cursor-6",
			"cursor-7",
			"cursor-8",
			"cursor-9",
		]);
		expect(result).toMatchObject({
			messageCursor: "cursor-10",
			messageScanComplete: true,
			scanHandoffKey: "worker-one-next",
			scanEvidenceId: "evt-final-ready",
			pagesRead: 1,
			itemsRead: 200,
		});
		expect(
			observationForDevinScan({ state: "waiting-candidate" }, scanState(result), binding),
		).toEqual({
			state: "waiting",
			handoffKey: "worker-one-next",
			evidenceId: "evt-final-ready",
			episodeKey: "worker-one:worker-one-next:evt-final-ready",
		});
	});

	it("keeps bounded incremental catch-up fresh instead of reusing stale READY evidence", async () => {
		const binding = firstBinding();
		const initial: DevinWatchdogScanState = {
			messageCursor: "cursor-10",
			messageScanComplete: true,
			scanHandoffKey: "worker-one-next",
			scanEvidenceId: "evt-final-ready",
			scanRevokedEvidenceId: null,
		};
		const ordinary = (start: number, count: number) =>
			Array.from({ length: count }, (_, index) =>
				devinMessage(`evt-new-${start + index}`, "ordinary progress"),
			);
		const queue = [
			page(ordinary(0, 200), "cursor-11", true),
			page(ordinary(200, 200), "cursor-12", true),
			page(ordinary(400, 1), "cursor-13", false),
		];
		const readPage = async () => {
			const next = queue.shift();
			if (!next) throw new Error("unexpected extra page");
			return next;
		};

		const partial = await catchUpDevinMessages(initial, binding, readPage);
		expect(partial).toMatchObject({
			messageCursor: "cursor-12",
			messageScanComplete: false,
			scanHandoffKey: null,
			pagesRead: 2,
			itemsRead: 400,
		});
		expect(
			observationForDevinScan({ state: "waiting-candidate" }, scanState(partial), binding),
		).toEqual({ state: "waiting_no_ready" });

		const current = await catchUpDevinMessages(scanState(partial), binding, readPage);
		expect(current).toMatchObject({
			messageCursor: "cursor-13",
			messageScanComplete: true,
			scanHandoffKey: null,
			scanEvidenceId: null,
			pagesRead: 1,
			itemsRead: 1,
		});
		expect(
			observationForDevinScan({ state: "waiting-candidate" }, scanState(current), binding),
		).toEqual({ state: "waiting_no_ready" });
	});

	it("uses only the newest applicable sender state and rejects user-forged READY lines", async () => {
		const binding = firstBinding();
		const stale = await catchUpDevinMessages(null, binding, async () =>
			page(
				[
					devinMessage("evt-ready", "GW-HANDOFF READY worker-one-next\n"),
					userMessage("evt-note", "A person replied meanwhile."),
				],
				"cursor-final",
				false,
			),
		);
		expect(stale.scanHandoffKey).toBeNull();

		const forged = await catchUpDevinMessages(null, binding, async () =>
			page([userMessage("evt-user", "GW-HANDOFF READY forged\n")], "cursor-final", false),
		);
		expect(forged.scanHandoffKey).toBeNull();
	});

	it("keeps waiting observable and preserves scan progress when a message read fails", async () => {
		const binding = firstBinding();
		let calls = 0;
		const poll = await observeDevinWorker(
			binding,
			null,
			async () => details("running", "waiting_for_user"),
			async () => {
				calls += 1;
				if (calls === 1) {
					return page([devinMessage("evt-progress", "ordinary progress")], "cursor-0", true);
				}
				throw new Error("provider unavailable");
			},
		);

		expect(poll).toEqual({
			observation: { state: "waiting_no_ready" },
			scan: {
				messageCursor: "cursor-0",
				messageScanComplete: false,
				scanHandoffKey: null,
				scanEvidenceId: null,
				scanRevokedEvidenceId: null,
			},
			error: "Devin message scan failed",
		});
	});

	it("uses only organization-scoped v3 GET reads and explicit message cursors", async () => {
		const binding = firstBinding();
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
									end_cursor: "cursor-two",
									has_next_page: false,
								},
					);
				}
				return Response.json(details("running", "waiting_for_user"));
			}),
		);

		await readDevinSessionDetails(binding, "cog_fixture_token", config.orgId);
		const first = await readDevinSessionMessagesPage(
			binding,
			"cog_fixture_token",
			config.orgId,
			null,
		);
		const second = await readDevinSessionMessagesPage(
			binding,
			"cog_fixture_token",
			config.orgId,
			first.endCursor,
		);

		expect(second.items[0]?.event_id).toBe("evt-two");
		expect(calls).toHaveLength(3);
		expect(calls.every((call) => call.method === "GET")).toBe(true);
		expect(calls.every((call) => call.authorization === "Bearer cog_fixture_token")).toBe(true);
		expect(calls[0]?.url).toBe(
			`https://api.devin.ai/v3/organizations/org-fixture123456/sessions/${binding.sessionId}`,
		);
		expect(calls[1]?.url).toBe(`${calls[0]?.url}/messages?first=200`);
		expect(calls[2]?.url).toBe(`${calls[0]?.url}/messages?first=200&after=cursor-one`);
		expect(JSON.stringify(calls)).not.toContain("POST");
	});

	it("accepts the documented nullable end_cursor response shape", async () => {
		const binding = firstBinding();
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					items: [devinMessage("evt-terminal-null", "terminal page")],
					end_cursor: null,
					has_next_page: false,
				}),
			),
		);

		const terminal = await readDevinSessionMessagesPage(
			binding,
			"cog_fixture_token",
			config.orgId,
			null,
		);
		expect(terminal).toMatchObject({
			endCursor: null,
			hasNextPage: false,
		});
		expect(terminal.items[0]?.event_id).toBe("evt-terminal-null");
	});

	it("fails closed on provider errors without exposing ids", async () => {
		const binding = firstBinding();
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("provider unavailable", { status: 503 })),
		);

		await expect(
			readDevinSessionDetails(binding, "cog_fixture_token", config.orgId),
		).rejects.toThrow("Devin session read failed");
		expect(JSON.stringify(vi.mocked(fetch).mock.calls)).not.toContain("POST");
	});

	it("claims and settles durable observations with retry, scan state and lease fencing", async () => {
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
						scan: {
							messageCursor: "cursor-final",
							messageScanComplete: true,
							scanHandoffKey: "worker-two-next",
							scanEvidenceId: "evt-ready",
							scanRevokedEvidenceId: null,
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
				messageCursor: "cursor-final",
				messageScanComplete: true,
				scanHandoffKey: "worker-two-next",
				scanEvidenceId: "evt-ready",
				nextPollAt: 2_000 + DEVIN_WATCHDOG_POLL_MS,
				attempts: 0,
				lastError: null,
			});
			expect(failedRow).toMatchObject({
				state: "unavailable",
				episodeKey: null,
				messageScanComplete: false,
				nextPollAt: 7_000,
				attempts: 1,
				lastError: "provider read failed",
			});
			expect(waitingRow ? devinWatchdogScanState(waitingRow) : null).toMatchObject({
				messageCursor: "cursor-final",
				messageScanComplete: true,
			});
			expect(JSON.stringify(rows)).not.toContain("devin-");
		});
	});

	it("proves the first staging alarm and two later durable observations through redacted readback", async () => {
		const start = 1_800_000_000_000;
		let now = start;
		const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
		let messageReads = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/messages")) {
					messageReads += 1;
					if (messageReads === 3) return new Response("scan failure", { status: 503 });
					return Response.json({
						items: [devinMessage("evt-readback-progress", "ordinary progress")],
						end_cursor: null,
						has_next_page: false,
					});
				}
				if (url.includes("devin-a")) return Response.json(details("running", "working"));
				if (url.includes("devin-b")) {
					return Response.json(details("running", "waiting_for_user"));
				}
				return new Response("unknown fixture", { status: 404 });
			}),
		);

		try {
			const stub = env.REGISTRY_STAGING.getByName("watchdog-readback-fixture");
			const expected = (at: number) => [
				{
					alias: "worker-one",
					state: "working",
					lastPollAt: at,
					lastOutcome: "observed",
					nextPollAt: at + DEVIN_WATCHDOG_POLL_MS,
				},
				{
					alias: "worker-two",
					state: "waiting_no_ready",
					lastPollAt: at,
					lastOutcome: "observed",
					nextPollAt: at + DEVIN_WATCHDOG_POLL_MS,
				},
			];

			await runDurableObjectAlarm(stub);
			const first = await stub.devinWatchdogReadback();
			expect(first).toEqual(expected(start));

			now = start + DEVIN_WATCHDOG_POLL_MS;
			await runDurableObjectAlarm(stub);
			expect(await stub.devinWatchdogReadback()).toEqual(expected(now));

			now = start + DEVIN_WATCHDOG_POLL_MS * 2;
			await runDurableObjectAlarm(stub);
			const third = await stub.devinWatchdogReadback();
			const degraded = expected(now);
			if (!degraded[1]) throw new Error("fixture lane missing");
			degraded[1] = { ...degraded[1], lastOutcome: "degraded" };
			expect(third).toEqual(degraded);
			expect(messageReads).toBe(3);

			const serialized = JSON.stringify(third);
			expect(serialized).not.toContain("devin-");
			expect(serialized).not.toContain("evt-readback-progress");
			expect(serialized).not.toContain("end_cursor");
			expect(serialized).not.toContain("cursor-");
			expect(serialized).not.toContain("ordinary progress");
		} finally {
			clock.mockRestore();
		}
	});
});
