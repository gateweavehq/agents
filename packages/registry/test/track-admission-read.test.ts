import { describe, expect, it } from "vitest";
import { readDevinTrackAdmission, readTrackAdmissionConfig } from "../src/track-admission-read";

/**
 * The positive and refusal fixtures below reproduce, field for field, the shapes of the
 * approved Track dispatch-admission route as relayed by the independent source review of
 * the Track side (its commit `a5b9651`, which is not yet pushed and so cannot be quoted
 * byte-for-byte here):
 *
 *   request:  exactly `{ workspace: <slug string>, taskKey: <canonical key> }`
 *   positive: `{ ok: true, authenticated: true, workspaceId, taskKey, taskRevision, lane,
 *               bindingId, registrationGeneration, approvalId, approvalExpiresAt,
 *               trackTaskState, holds, evidenceAt }`
 *   refusal:  `{ ok: false, authenticated: true, reason, evidenceAt }`
 *
 * with the discriminating facts the review called out first: the request's workspace is a
 * bare slug string (never a nested object); `registrationGeneration` and `approvalId` are
 * Track protocol ids verbatim — any 1-64 character string, punctuation such as `rotation/2`
 * included, exactly as `const id = z.string().min(1).max(64)` in Track's
 * packages/protocol/src/mutations.ts defines; and the fixture's Track workspace id (`tw_…`)
 * is a different identity from the local Agents workspace id (`aw_…`), as the two systems'
 * ids are in production. Track's lane-registration source (`packages/sync-server/src/lanes.ts`,
 * generation "random and immutable") corroborates the server-stored generation.
 *
 * The eight canonical refusal codes are documented in the approved Track admission slice:
 * key lookup (`task-not-found`), eligibility (`task-ineligible`), ownership
 * (`owner-unresolved`), approval (`approval-missing`), holds (`holds-unknown`, then
 * `holds-overflow`), status category (`status-category-mismatch`) and the transport's
 * move-state guard (`workspace-moving`).
 */

const ADMISSION_URL = "https://track.example.test/api/dispatch-admission";
const credential = "fixture-credential";
const now = 1_800_000_000_000;

const configInput = {
	enabled: true,
	admissionUrl: ADMISSION_URL,
	workspaceSlug: "gateweave",
	agentsWorkspaceId: "aw_local_agents",
	trackWorkspaceId: "tw_remote_track",
	taskKey: "AGT-275",
	// Track's real task state names, never invented ones.
	admittedStates: ["todo", "in_progress"],
};
const config = readTrackAdmissionConfig(JSON.stringify(configInput));
if (!config) throw new Error("fixture config invalid");

const readInputFixture = {
	lane: "worker-one",
	bindingId: "binding-one",
	// Track ids verbatim: punctuation is legal and stored as written.
	registrationGeneration: "rotation/2",
	approvalId: "apv_123+refresh",
	taskRevision: 42,
};

function positiveWire(overrides: Record<string, unknown> = {}) {
	return {
		ok: true,
		authenticated: true,
		workspaceId: "tw_remote_track",
		taskKey: "AGT-275",
		taskRevision: 42,
		lane: "worker-one",
		bindingId: "binding-one",
		registrationGeneration: "rotation/2",
		approvalId: "apv_123+refresh",
		approvalExpiresAt: now + 60 * 60_000,
		trackTaskState: "in_progress",
		holds: [],
		evidenceAt: now - 5_000,
		...overrides,
	};
}

function refusalWire(overrides: Record<string, unknown> = {}) {
	return {
		ok: false,
		authenticated: true,
		reason: "no-authorized-work",
		evidenceAt: now - 2_000,
		...overrides,
	};
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function fakeFetch(response: () => Promise<Response> | Response) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const fetcher: FetchLike = async (input, init) => {
		calls.push({ url: String(input), init });
		return response();
	};
	return { calls, fetcher };
}

function jsonResponse(
	body: unknown,
	init: { status?: number; headers?: Record<string, string> } = {},
) {
	return Response.json(body, { status: init.status ?? 200, headers: init.headers });
}

function fixedClock(at = now) {
	return () => at;
}

function readWith(
	fetcher: FetchLike,
	input: unknown = readInputFixture,
	clock: () => number = fixedClock(),
) {
	return readDevinTrackAdmission(input, config, credential, clock, fetcher);
}

describe("config pinning", () => {
	it("accepts only the exact canonical dispatch-admission endpoint", () => {
		const bad = [
			"http://track.example.test/api/dispatch-admission",
			"https://user@track.example.test/api/dispatch-admission",
			"https://track.example.test:443/api/dispatch-admission",
			"https://TRACK.example.test/api/dispatch-admission",
			"https://track.example.test/api/dispatch-admission?x=1",
			"https://track.example.test/api/dispatch-admission#frag",
			"https://track.example.test/",
			// Any other path on the right host is not the admission endpoint.
			"https://track.example.test/api/events",
			"https://track.example.test/api/dispatch-admission/extra",
			"https://track.example.test/api/dispatch-admissions",
		];
		for (const admissionUrl of bad) {
			expect(readTrackAdmissionConfig(JSON.stringify({ ...configInput, admissionUrl }))).toBe(null);
		}
		expect(readTrackAdmissionConfig(JSON.stringify(configInput))?.admissionUrl).toBe(ADMISSION_URL);
	});

	it("accepts equal text across the two namespaces: each identity is validated in context", async () => {
		const equal = readTrackAdmissionConfig(
			JSON.stringify({
				...configInput,
				agentsWorkspaceId: "same-text",
				trackWorkspaceId: "same-text",
			}),
		);
		expect(equal).not.toBe(null);
		// With equal text the read still validates the wire in the Track context and projects
		// the Agents context: the positive carries the local identity in the ingest shape.
		const wire = positiveWire({ workspaceId: "same-text" });
		const { fetcher } = fakeFetch(() => jsonResponse(wire));
		const outcome = await readDevinTrackAdmission(
			readInputFixture,
			equal,
			credential,
			fixedClock(),
			fetcher,
		);
		if (outcome.kind !== "positive") throw new Error("expected positive");
		expect(outcome.evidence.workspaceId).toBe("same-text");
	});

	it("refuses crossed identities even when the text is plausible in the other namespace", async () => {
		// Wire echoing the local Agents id rather than the pinned Track one is confusion.
		const crossed = fakeFetch(() => jsonResponse(positiveWire({ workspaceId: "aw_local_agents" })));
		expect(await readWith(crossed.fetcher)).toEqual({
			kind: "refused",
			reason: "identity_mismatch",
		});
		// And a foreign Track workspace entirely.
		const foreign = fakeFetch(() => jsonResponse(positiveWire({ workspaceId: "tw_elsewhere" })));
		expect(await readWith(foreign.fetcher)).toEqual({
			kind: "refused",
			reason: "identity_mismatch",
		});
	});

	it("rejects a disabled or malformed setting", () => {
		expect(readTrackAdmissionConfig(undefined)).toBe(null);
		expect(readTrackAdmissionConfig("not json")).toBe(null);
		expect(readTrackAdmissionConfig(JSON.stringify({ ...configInput, enabled: false }))).toBe(null);
		expect(
			readTrackAdmissionConfig(
				JSON.stringify({ ...configInput, admittedStates: ["todo", "todo"] }),
			),
		).toBe(null);
	});

	it("allows narrowing the admitted states but never widening past todo/in_progress", async () => {
		// Narrowing is the deployment's own discipline.
		const narrow = readTrackAdmissionConfig(
			JSON.stringify({ ...configInput, admittedStates: ["todo"] }),
		);
		expect(narrow).not.toBe(null);
		// Widening is impossible even with an otherwise exact configuration.
		for (const admittedStates of [
			["todo", "in_progress", "in_review"],
			["backlog"],
			["done", "todo"],
		]) {
			expect(readTrackAdmissionConfig(JSON.stringify({ ...configInput, admittedStates }))).toBe(
				null,
			);
		}
		// And a widened config can therefore never make a valid envelope positive: the exact
		// valid envelope in an in_review spelling is refused against the hard upper bound even
		// if a caller tried to hand-edit the state through.
		const { fetcher } = fakeFetch(() =>
			jsonResponse(positiveWire({ trackTaskState: "in_review" })),
		);
		expect(await readWith(fetcher)).toEqual({ kind: "refused", reason: "state_not_admitted" });
	});
});

describe("the request shape", () => {
	it("sends exactly the strict JSON Track accepts, and nothing else", async () => {
		const { calls, fetcher } = fakeFetch(() => jsonResponse(positiveWire()));
		await readWith(fetcher);
		expect(calls.length).toBe(1);
		const call = calls[0];
		expect(call?.url).toBe(ADMISSION_URL);
		expect(call?.init?.method).toBe("POST");
		expect(call?.init?.redirect).toBe("manual");
		// Exactly the two fields: the bare slug string and the canonical key. No nested
		// workspace object, and none of the server-read pins the answer must carry.
		const sent = JSON.parse(String(call?.init?.body));
		expect(sent).toEqual({ workspace: "gateweave", taskKey: "AGT-275" });
		expect(Object.keys(sent).sort()).toEqual(["taskKey", "workspace"]);
		const headers = call?.init?.headers as Record<string, string>;
		expect(headers.authorization).toBe(`Bearer ${credential}`);
	});
});

describe("positive reads", () => {
	it("accepts fully validating evidence", async () => {
		const { fetcher } = fakeFetch(() => jsonResponse(positiveWire()));
		expect((await readWith(fetcher)).kind).toBe("positive");
	});

	it("projects the ingest shape with the local Agents workspace id, never the wire's", async () => {
		const { fetcher } = fakeFetch(() => jsonResponse(positiveWire()));
		const outcome = await readWith(fetcher);
		if (outcome.kind !== "positive") throw new Error("expected positive");
		expect(outcome.evidence).toEqual({
			authenticated: true,
			workspaceId: "aw_local_agents",
			lane: "worker-one",
			bindingId: "binding-one",
			ownerLane: "worker-one",
			ownerBindingId: "binding-one",
			taskKey: "AGT-275",
			taskRevision: 42,
			trackTaskState: "in_progress",
			trackApprovalPositive: true,
			evidenceAt: now - 5_000,
			approvalExpiresAt: now + 60 * 60_000,
			holds: [],
		});
		// The remote Track identity must never leak into the local ingest projection.
		expect(JSON.stringify(outcome.evidence)).not.toContain("tw_remote_track");
		expect(Object.isFrozen(outcome.evidence)).toBe(true);
	});

	it("keeps the validated pins, including the remote workspace identity, for re-read checks", async () => {
		const { fetcher } = fakeFetch(() => jsonResponse(positiveWire()));
		const outcome = await readWith(fetcher);
		if (outcome.kind !== "positive") throw new Error("expected positive");
		expect(outcome.reReadPins).toEqual({
			trackWorkspaceId: "tw_remote_track",
			taskKey: "AGT-275",
			registrationGeneration: "rotation/2",
			approvalId: "apv_123+refresh",
			approvalExpiresAt: now + 60 * 60_000,
			taskRevision: 42,
			evidenceAt: now - 5_000,
		});
		expect(Object.isFrozen(outcome.reReadPins)).toBe(true);
	});
});

describe("the discriminating type pins", () => {
	it("refuses a numeric registration generation as malformed, even when it matches", async () => {
		// A server (or a confused client fixture) emitting the generation as a number is not
		// Track's shape at all: strict schema refusal, never a numeric comparison.
		const numeric = fakeFetch(() => jsonResponse(positiveWire({ registrationGeneration: 7 })));
		expect(await readWith(numeric.fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});
	});

	it("refuses a numeric generation in the read input itself", async () => {
		const { calls, fetcher } = fakeFetch(() => jsonResponse(positiveWire()));
		expect(await readWith(fetcher, { ...readInputFixture, registrationGeneration: 7 })).toEqual({
			kind: "refused",
			reason: "invalid_read",
		});
		expect(calls.length).toBe(0);
	});

	it("accepts punctuation-heavy Track ids verbatim and pins them exactly", async () => {
		// `rotation/2` and `apv_123+refresh` are legal 1-64 character Track ids: the positive
		// control itself exercises them. Equality stays verbatim — the same characters shifted
		// by one rotation mismatch.
		const { fetcher } = fakeFetch(() => jsonResponse(positiveWire()));
		expect((await readWith(fetcher)).kind).toBe("positive");

		const rotated = fakeFetch(() =>
			jsonResponse(positiveWire({ registrationGeneration: "rotation/3" })),
		);
		expect(await readWith(rotated.fetcher)).toEqual({
			kind: "refused",
			reason: "generation_mismatch",
		});

		const otherApproval = fakeFetch(() =>
			jsonResponse(positiveWire({ approvalId: "apv_123+rotate" })),
		);
		expect(await readWith(otherApproval.fetcher)).toEqual({
			kind: "refused",
			reason: "approval_mismatch",
		});
	});

	it("refuses empty or overlong Track ids in the wire as malformed", async () => {
		for (const registrationGeneration of ["", "x".repeat(65)]) {
			const { fetcher } = fakeFetch(() => jsonResponse(positiveWire({ registrationGeneration })));
			expect(await readWith(fetcher)).toEqual({ kind: "refused", reason: "malformed_evidence" });
		}
	});

	it("never projects either Track id into the ingest evidence", async () => {
		const { fetcher } = fakeFetch(() => jsonResponse(positiveWire()));
		const outcome = await readWith(fetcher);
		if (outcome.kind !== "positive") throw new Error("expected positive");
		expect(JSON.stringify(outcome.evidence)).not.toContain("rotation/2");
		expect(JSON.stringify(outcome.evidence)).not.toContain("apv_123+refresh");
		// …while the re-read pins keep them verbatim for the next comparison.
		expect(outcome.reReadPins.registrationGeneration).toBe("rotation/2");
		expect(outcome.reReadPins.approvalId).toBe("apv_123+refresh");
	});

	it("compares the wire against the pinned Track id, not the local Agents one", async () => {
		// Evidence echoing the local Agents workspace id is identity confusion, not evidence.
		const confused = fakeFetch(() =>
			jsonResponse(positiveWire({ workspaceId: "aw_local_agents" })),
		);
		expect(await readWith(confused.fetcher)).toEqual({
			kind: "refused",
			reason: "identity_mismatch",
		});
	});
});

describe("authenticated refusals", () => {
	it.each([
		"task-not-found",
		"task-ineligible",
		"owner-unresolved",
		"approval-missing",
		"holds-unknown",
		"holds-overflow",
		"status-category-mismatch",
		"workspace-moving",
	])(
		"passes the canonical refusal code %s through verbatim as a definitive answer",
		async (reason) => {
			const { fetcher } = fakeFetch(() => jsonResponse(refusalWire({ reason })));
			expect(await readWith(fetcher)).toEqual({
				kind: "track_refused",
				reason,
				evidenceAt: now - 2_000,
			});
		},
	);

	it("maps any other server reason to the fixed marker", async () => {
		for (const reason of ["some-future-refusal", "the workspace is on hold, call us"]) {
			const { fetcher } = fakeFetch(() => jsonResponse(refusalWire({ reason })));
			expect(await readWith(fetcher)).toEqual({
				kind: "track_refused",
				reason: "refused",
				evidenceAt: now - 2_000,
			});
		}
	});

	it("never substitutes a refusal into a positive or a positive into a refusal", async () => {
		const mixed = { ...positiveWire(), ok: false, reason: "release-hold" };
		expect((await readWith(fakeFetch(() => jsonResponse(mixed)).fetcher)).kind).not.toBe(
			"positive",
		);

		const positiveAsRefusal = fakeFetch(() => jsonResponse({ ...refusalWire(), ok: true }));
		expect(await readWith(positiveAsRefusal.fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});

		const noOk = positiveWire();
		delete (noOk as Record<string, unknown>).ok;
		expect(await readWith(fakeFetch(() => jsonResponse(noOk)).fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});
	});

	it("clock-checks refusal evidence like positive evidence", async () => {
		const stale = fakeFetch(() => jsonResponse(refusalWire({ evidenceAt: now - 31_000 })));
		expect(await readWith(stale.fetcher)).toEqual({ kind: "refused", reason: "stale_evidence" });

		const future = fakeFetch(() => jsonResponse(refusalWire({ evidenceAt: now + 1 })));
		expect(await readWith(future.fetcher)).toEqual({ kind: "refused", reason: "future_evidence" });
	});

	it("treats an unauthenticated or malformed refusal envelope as malformed evidence", async () => {
		const lying = fakeFetch(() => jsonResponse(refusalWire({ authenticated: false })));
		expect(await readWith(lying.fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});

		const extraKey = fakeFetch(() => jsonResponse(refusalWire({ detail: "free text" })));
		expect(await readWith(extraKey.fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});
	});
});

describe("redirects and alternate URLs", () => {
	it("refuses a redirect without following it, even to the same host", async () => {
		const { calls, fetcher } = fakeFetch(
			() => new Response(null, { status: 302, headers: { location: ADMISSION_URL } }),
		);
		const outcome = await readWith(fetcher);
		expect(outcome).toEqual({ kind: "refused", reason: "redirected" });
		expect(calls.length).toBe(1);
	});
});

describe("identity and scope", () => {
	it("refuses evidence echoing the wrong workspace or task", async () => {
		for (const overrides of [{ workspaceId: "tw_other" }, { taskKey: "AGT-999" }]) {
			const { fetcher } = fakeFetch(() => jsonResponse(positiveWire(overrides)));
			expect(await readWith(fetcher)).toEqual({ kind: "refused", reason: "identity_mismatch" });
		}
	});

	it("refuses lane, binding, generation, approval or revision mismatches", async () => {
		const cases: [Record<string, unknown>, string][] = [
			[{ lane: "worker-two" }, "lane_mismatch"],
			[{ bindingId: "binding-two" }, "binding_mismatch"],
			[{ registrationGeneration: "rotation/3" }, "generation_mismatch"],
			[{ approvalId: "apv_999" }, "approval_mismatch"],
			[{ taskRevision: 43 }, "revision_mismatch"],
		];
		for (const [overrides, reason] of cases) {
			const { fetcher } = fakeFetch(() => jsonResponse(positiveWire(overrides)));
			expect(await readWith(fetcher)).toEqual({ kind: "refused", reason });
		}
	});

	it("refuses a credential with whitespace and a missing one without any fetch", async () => {
		const { calls, fetcher } = fakeFetch(() => jsonResponse(positiveWire()));
		expect(
			await readDevinTrackAdmission(readInputFixture, config, undefined, fixedClock(), fetcher),
		).toEqual({ kind: "refused", reason: "missing_credential" });
		expect(
			await readDevinTrackAdmission(
				readInputFixture,
				config,
				` ${credential}`,
				fixedClock(),
				fetcher,
			),
		).toEqual({ kind: "refused", reason: "missing_credential" });
		expect(calls.length).toBe(0);
	});
});

describe("malformed and oversize evidence", () => {
	it("refuses broken JSON, schema violations and non-JSON content types", async () => {
		const broken = new Response("not json{", {
			status: 200,
			headers: { "content-type": "application/json" },
		});
		expect(await readWith(fakeFetch(() => broken).fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});

		const extra = jsonResponse({ ...positiveWire(), unexpected: true });
		expect(await readWith(fakeFetch(() => extra).fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});

		const missing = positiveWire();
		delete (missing as Record<string, unknown>).registrationGeneration;
		expect(await readWith(fakeFetch(() => jsonResponse(missing)).fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});

		const html = new Response(JSON.stringify(positiveWire()), {
			status: 200,
			headers: { "content-type": "text/html" },
		});
		expect(await readWith(fakeFetch(() => html).fetcher)).toEqual({
			kind: "refused",
			reason: "malformed_evidence",
		});
	});

	it("refuses a body beyond the evidence cap as oversize", async () => {
		const huge = `${JSON.stringify(positiveWire())}${" ".repeat(17 * 1024)}`;
		const { fetcher } = fakeFetch(
			() => new Response(huge, { status: 200, headers: { "content-type": "application/json" } }),
		);
		expect(await readWith(fetcher)).toEqual({ kind: "refused", reason: "oversize_evidence" });
	});
});

describe("the injected clock", () => {
	it("refuses any future evidence outright, however small the gap", async () => {
		// Exactly the claim store's discipline: no skew tolerance anywhere in the chain.
		for (const gap of [1, 4_000]) {
			const future = fakeFetch(() => jsonResponse(positiveWire({ evidenceAt: now + gap })));
			expect(await readWith(future.fetcher)).toEqual({
				kind: "refused",
				reason: "future_evidence",
			});
		}
	});

	it("refuses stale evidence", async () => {
		const stale = fakeFetch(() => jsonResponse(positiveWire({ evidenceAt: now - 31_000 })));
		expect(await readWith(stale.fetcher)).toEqual({ kind: "refused", reason: "stale_evidence" });
	});

	it("refuses an approval expired at read time or already expired when the evidence was made", async () => {
		const expiredNow = fakeFetch(() => jsonResponse(positiveWire({ approvalExpiresAt: now })));
		expect(await readWith(expiredNow.fetcher)).toEqual({
			kind: "refused",
			reason: "approval_expired",
		});

		// expiry strictly after evidenceAt is required: equal is already dead.
		const bornExpired = fakeFetch(() =>
			jsonResponse(positiveWire({ approvalExpiresAt: now - 5_000 })),
		);
		expect(await readWith(bornExpired.fetcher)).toEqual({
			kind: "refused",
			reason: "approval_expired",
		});
	});

	it("evaluates expiry with the clock after the I/O: evidence dying in flight is expired", async () => {
		// The answer is made with approvalExpiresAt comfortably after the evidence, but the
		// clock advances past expiry while the response is in flight. A client reading the
		// clock before the fetch would accept; the injected post-I/O clock refuses.
		let tick = now;
		const dying = positiveWire({
			evidenceAt: now - 5_000,
			approvalExpiresAt: now + 10_000,
		});
		const fetcher: FetchLike = async () => {
			tick = now + 10_001;
			return jsonResponse(dying);
		};
		const outcome = await readDevinTrackAdmission(
			readInputFixture,
			config,
			credential,
			() => tick,
			fetcher,
		);
		expect(outcome).toEqual({ kind: "refused", reason: "approval_expired" });
	});

	it("evaluates staleness with the clock after the I/O: evidence aging in flight is stale", async () => {
		let tick = now;
		const aging = positiveWire({ evidenceAt: now - 29_000 });
		const fetcher: FetchLike = async () => {
			tick = now + 2_000;
			return jsonResponse(aging);
		};
		const outcome = await readDevinTrackAdmission(
			readInputFixture,
			config,
			credential,
			() => tick,
			fetcher,
		);
		expect(outcome).toEqual({ kind: "refused", reason: "stale_evidence" });
	});
});

describe("holds", () => {
	it("refuses any hold, known or unknown, rather than dropping it", async () => {
		const { fetcher } = fakeFetch(() =>
			jsonResponse(positiveWire({ holds: ["some-future-hold"] })),
		);
		const outcome = await readWith(fetcher);
		expect(outcome.kind).toBe("refused");
		if (outcome.kind === "refused") {
			expect(outcome.reason).toBe("held");
			expect(outcome.holds).toEqual(["some-future-hold"]);
		}
	});

	it("treats unsorted or repeated holds as malformed evidence", async () => {
		for (const holds of [
			["incident", "billing"],
			["billing", "billing"],
		]) {
			const { fetcher } = fakeFetch(() => jsonResponse(positiveWire({ holds })));
			expect(await readWith(fetcher)).toEqual({ kind: "refused", reason: "malformed_evidence" });
		}
		const sorted = fakeFetch(() => jsonResponse(positiveWire({ holds: ["billing", "incident"] })));
		const outcome = await readWith(sorted.fetcher);
		expect(outcome.kind).toBe("refused");
		if (outcome.kind === "refused") expect(outcome.reason).toBe("held");
	});
});

describe("allowed states", () => {
	it("refuses a state outside the pinned admitted set", async () => {
		const { fetcher } = fakeFetch(() => jsonResponse(positiveWire({ trackTaskState: "backlog" })));
		expect(await readWith(fetcher)).toEqual({ kind: "refused", reason: "state_not_admitted" });
	});

	it("accepts every pinned admitted state, using Track's real state names", async () => {
		for (const trackTaskState of ["todo", "in_progress"]) {
			const { fetcher } = fakeFetch(() => jsonResponse(positiveWire({ trackTaskState })));
			expect((await readWith(fetcher)).kind).toBe("positive");
		}
	});
});

describe("statuses and transport", () => {
	it("honors Retry-After only when finite and within the safe bound", async () => {
		const limited = fakeFetch(
			() => new Response(null, { status: 429, headers: { "retry-after": "60" } }),
		);
		expect(await readWith(limited.fetcher)).toEqual({
			kind: "retry",
			reason: "retryable_status",
			retryAfterMs: 60_000,
		});

		// Exactly at the report path's fifteen-minute ceiling the guidance is still honored.
		const ceiling = fakeFetch(
			() => new Response(null, { status: 429, headers: { "retry-after": "900" } }),
		);
		expect(await readWith(ceiling.fetcher)).toEqual({
			kind: "retry",
			reason: "retryable_status",
			retryAfterMs: 900_000,
		});

		// One second beyond it, malformed or overflowing values read as no guidance at all.
		for (const header of ["901", "99999999999999999999", "-5", "soon"]) {
			const beyond = fakeFetch(
				() => new Response(null, { status: 429, headers: { "retry-after": header } }),
			);
			expect(await readWith(beyond.fetcher)).toEqual({
				kind: "retry",
				reason: "retryable_status",
				retryAfterMs: null,
			});
		}
	});

	it("retries the other retryable statuses without guidance", async () => {
		for (const status of [408, 500, 503]) {
			const { fetcher } = fakeFetch(() => new Response(null, { status }));
			expect((await readWith(fetcher)).kind).toBe("retry");
		}
	});

	it("refuses non-retryable statuses without echoing their bodies", async () => {
		for (const status of [400, 401, 403, 404, 422]) {
			const { fetcher } = fakeFetch(
				() =>
					new Response(`secret detail ${credential}`, {
						status,
						headers: { "content-type": "application/json" },
					}),
			);
			const outcome = await readWith(fetcher);
			expect(outcome).toEqual({ kind: "refused", reason: "unexpected_status" });
			expect(JSON.stringify(outcome)).not.toContain(credential);
		}
	});

	it("treats a transport failure as retryable, never as evidence", async () => {
		const { fetcher } = fakeFetch(() => Promise.reject(new Error("network down")));
		expect(await readWith(fetcher)).toEqual({
			kind: "retry",
			reason: "transport",
			retryAfterMs: null,
		});
	});

	it("makes exactly one request per read, whatever the outcome", async () => {
		for (const response of [
			() => jsonResponse(positiveWire()),
			() => new Response(null, { status: 503 }),
			() => Promise.reject(new Error("down")),
		]) {
			const { calls, fetcher } = fakeFetch(response);
			await readWith(fetcher);
			expect(calls.length).toBe(1);
		}
	});
});
