import { describe, expect, it } from "vitest";
import {
	devinTrackHookLaneFor,
	readDevinTrackHookConfig,
	readDevinTrackHookEvidence,
} from "../src";

/**
 * Synthetic coverage of the registry's Track hook: the exact-pin configuration, the dedicated
 * credential discipline and the fail-closed mapping of every non-positive answer. All wire
 * traffic is a synthetic in-test fetch; nothing here reaches a network.
 */

const ADMISSION_URL = "https://track.example.test/api/dispatch-admission";
const CREDENTIAL = "hook-read-credential";

const lane = {
	lane: "lane-one",
	bindingId: "worker-one",
	sessionHandle: "opaque-handle-one",
	dispatcherSender: "dispatcher-one",
} as const;

const hookLaneOne = {
	lane: "lane-one",
	bindingId: "worker-one",
	sessionHandle: "opaque-handle-one",
	taskKey: "AGT-275",
	taskRevision: 42,
	registrationGeneration: "rotation/2",
	approvalId: "apv_123+refresh",
};

function hookSetting(
	overrides: Record<string, unknown> = {},
	laneOverrides: Record<string, unknown> = {},
) {
	return JSON.stringify({
		enabled: true,
		admissionUrl: ADMISSION_URL,
		workspaceSlug: "gateweave",
		agentsWorkspaceId: "dispatcher-hook",
		trackWorkspaceId: "tw_remote_track",
		admittedStates: ["todo", "in_progress"],
		lanes: [{ ...hookLaneOne, ...laneOverrides }],
		...overrides,
	});
}

function positiveWire(overrides: Record<string, unknown> = {}) {
	const now = Date.now();
	return {
		ok: true,
		authenticated: true,
		workspaceId: "tw_remote_track",
		taskKey: "AGT-275",
		taskRevision: 42,
		lane: "lane-one",
		bindingId: "worker-one",
		registrationGeneration: "rotation/2",
		approvalId: "apv_123+refresh",
		approvalExpiresAt: now + 60 * 60_000,
		trackTaskState: "todo",
		holds: [],
		evidenceAt: now - 1_000,
		...overrides,
	};
}

function fakeFetch(handler: (body: { workspace?: unknown; taskKey?: unknown }) => Response) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		calls.push({ url: String(input), init });
		const body = JSON.parse(String(init?.body));
		return handler(body);
	};
	return { calls, fetcher };
}

async function readWith(
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
	setting: string | undefined = hookSetting(),
	credential: string | undefined = CREDENTIAL,
	workspaceId = "dispatcher-hook",
) {
	return readDevinTrackHookEvidence(setting, workspaceId, lane, credential, Date.now, fetcher);
}

describe("the hook configuration", () => {
	it("parses the exact opt-in and freezes it", () => {
		const config = readDevinTrackHookConfig(hookSetting());
		expect(config?.agentsWorkspaceId).toBe("dispatcher-hook");
		expect(config?.lanes).toHaveLength(1);
		expect(Object.isFrozen(config)).toBe(true);
		expect(Object.isFrozen(config?.lanes[0])).toBe(true);
	});

	it("is absent by default: no setting or malformed JSON is no configuration", () => {
		expect(readDevinTrackHookConfig(undefined)).toBeNull();
		expect(readDevinTrackHookConfig("")).toBeNull();
		expect(readDevinTrackHookConfig("not json")).toBeNull();
		expect(
			readDevinTrackHookConfig(JSON.stringify({ ...JSON.parse(hookSetting()), extra: 1 })),
		).toBeNull();
		expect(readDevinTrackHookConfig(hookSetting({ enabled: false }))).toBeNull();
	});

	it("rejects duplicate lane rows and oversized settings", () => {
		const two = JSON.parse(hookSetting());
		two.lanes.push({ ...hookLaneOne });
		expect(readDevinTrackHookConfig(JSON.stringify(two))).toBeNull();
		expect(readDevinTrackHookConfig(" ".repeat(4097))).toBeNull();
	});

	it("pins the exact workspace and lane/binding/session triple, nothing near it", () => {
		const config = readDevinTrackHookConfig(hookSetting());
		expect(devinTrackHookLaneFor(config, "dispatcher-hook", lane)?.taskKey).toBe("AGT-275");
		for (const wrong of [
			["other-workspace", lane],
			["dispatcher-hook", { ...lane, lane: "lane-two" }],
			["dispatcher-hook", { ...lane, bindingId: "worker-two" }],
			["dispatcher-hook", { ...lane, sessionHandle: "opaque-handle-two" }],
		] as const) {
			expect(devinTrackHookLaneFor(config, wrong[0], wrong[1])).toBeNull();
		}
		// A config naming a neighboring lane is not partially valid for this lane.
		const neighbor = readDevinTrackHookConfig(
			hookSetting(
				{},
				{ lane: "lane-two", bindingId: "worker-two", sessionHandle: "opaque-handle-two" },
			),
		);
		expect(devinTrackHookLaneFor(neighbor, "dispatcher-hook", lane)).toBeNull();
	});
});

describe("the hook evidence read", () => {
	it("returns positive evidence for the fully injected valid case", async () => {
		const { calls, fetcher } = fakeFetch(() => Response.json(positiveWire()));
		const evidence = await readWith(fetcher);
		expect(evidence).not.toBeNull();
		expect(evidence?.workspaceId).toBe("dispatcher-hook");
		expect(evidence?.taskKey).toBe("AGT-275");
		expect(evidence?.taskRevision).toBe(42);
		expect(evidence?.trackApprovalPositive).toBe(true);
		expect(calls).toHaveLength(1);
		// Exactly the strict two-field body, and the credential rides only its one header.
		const sent = JSON.parse(String(calls[0]?.init?.body));
		expect(sent).toEqual({ workspace: "gateweave", taskKey: "AGT-275" });
		expect(String(calls[0]?.init?.headers && JSON.stringify(calls[0].init.headers))).toContain(
			CREDENTIAL,
		);
		// The evidence and anything derived from it never carry the credential or the Track ids.
		expect(JSON.stringify(evidence)).not.toContain(CREDENTIAL);
		expect(JSON.stringify(evidence)).not.toContain("rotation/2");
		expect(JSON.stringify(evidence)).not.toContain("apv_123+refresh");
	});

	it("reads nothing without the dedicated credential, and never logs or retains it", async () => {
		const { calls, fetcher } = fakeFetch(() => Response.json(positiveWire()));
		// Absent by default: an unset binding means the read never happens.
		expect(
			await readDevinTrackHookEvidence(
				hookSetting(),
				"dispatcher-hook",
				lane,
				undefined,
				Date.now,
				fetcher,
			),
		).toBeNull();
		expect(await readWith(fetcher, hookSetting(), "")).toBeNull();
		expect(await readWith(fetcher, hookSetting(), "  padded  ")).toBeNull();
		expect(calls).toHaveLength(0);
	});

	it("reads nothing when the config is unset, malformed or pinned elsewhere", async () => {
		const { calls, fetcher } = fakeFetch(() => Response.json(positiveWire()));
		expect(
			await readDevinTrackHookEvidence(
				undefined,
				"dispatcher-hook",
				lane,
				CREDENTIAL,
				Date.now,
				fetcher,
			),
		).toBeNull();
		expect(await readWith(fetcher, "not json")).toBeNull();
		expect(await readWith(fetcher, hookSetting(), CREDENTIAL, "another-workspace")).toBeNull();
		// Config for a neighbor lane triple only.
		expect(
			await readWith(
				fetcher,
				hookSetting(
					{},
					{ lane: "lane-two", bindingId: "worker-two", sessionHandle: "opaque-handle-two" },
				),
			),
		).toBeNull();
		// Admission-level validation still applies through the client's own parser.
		expect(
			await readWith(
				fetcher,
				hookSetting({ admissionUrl: "http://insecure.test/api/dispatch-admission" }),
			),
		).toBeNull();
		expect(
			await readWith(
				fetcher,
				hookSetting({ admittedStates: ["todo", "in_progress", "in_review"] }),
			),
		).toBeNull();
		expect(calls).toHaveLength(0);
	});

	it("maps every refused wire answer to no evidence, never to a positive ingest", async () => {
		const now = Date.now();
		for (const reason of [
			"task-not-found",
			"task-ineligible",
			"owner-unresolved",
			"approval-missing",
			"holds-unknown",
			"holds-overflow",
			"status-category-mismatch",
			"workspace-moving",
		]) {
			const { fetcher } = fakeFetch(() =>
				Response.json({ ok: false, authenticated: true, reason, evidenceAt: now - 1_000 }),
			);
			expect(await readWith(fetcher)).toBeNull();
		}
		// Active holds, stale evidence and retryable statuses are likewise unknown, not positive.
		const held = fakeFetch(() => Response.json(positiveWire({ holds: ["freeze"] })));
		expect(await readWith(held.fetcher)).toBeNull();
		const stale = fakeFetch(() => Response.json(positiveWire({ evidenceAt: now - 60_000 })));
		expect(await readWith(stale.fetcher)).toBeNull();
		const busy = fakeFetch(() => new Response("busy", { status: 503 }));
		expect(await readWith(busy.fetcher)).toBeNull();
		const moved = fakeFetch(
			() => new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } }),
		);
		expect(await readWith(moved.fetcher)).toBeNull();
	});

	it("reads nothing when the wire drifts from any exact pin", async () => {
		for (const drift of [
			{ workspaceId: "tw_elsewhere" },
			{ workspaceId: "dispatcher-hook" },
			{ lane: "lane-two" },
			{ bindingId: "worker-two" },
			{ registrationGeneration: "rotation/3" },
			{ approvalId: "apv_123+rotate" },
			{ taskKey: "AGT-276" },
			{ taskRevision: 43 },
		]) {
			const { fetcher } = fakeFetch(() => Response.json(positiveWire(drift)));
			expect(await readWith(fetcher)).toBeNull();
		}
	});
});
