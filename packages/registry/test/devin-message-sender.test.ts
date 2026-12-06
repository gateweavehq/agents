import { describe, expect, it } from "vitest";
import {
	type DevinMessageSenderConfig,
	devinDispatchReceiptLine,
	devinMessageSendIsUncertain,
	readDevinDispatchReceipt,
	readDevinMessageSenderConfig,
	sendPreparedDevinMessage,
} from "../src/devin-message-sender";

const dispatchId = `dsp_${"a".repeat(32)}`;
const otherDispatchId = `dsp_${"b".repeat(32)}`;
const receiptLine = `GW-DISPATCH-RECEIPT ${dispatchId}`;
const token = "fixture-send-token";
const workerOneSession = `devin-${"a".repeat(32)}`;
const workerTwoSession = `devin-${"b".repeat(32)}`;
const workerThreeSession = `devin-${"c".repeat(32)}`;
const configInput = {
	enabled: true,
	orgId: "org-fixture123456",
	sessions: [
		{ bindingId: "worker-one", sessionId: workerOneSession },
		{ bindingId: "worker-two", sessionId: workerTwoSession },
	],
};
const config = readDevinMessageSenderConfig(JSON.stringify(configInput));
if (!config) throw new Error("fixture config invalid");

const dispatch = {
	orgId: configInput.orgId,
	bindingId: "worker-one",
	dispatchId,
	message: `Continue the claimed task.\n\n${receiptLine}`,
};

function acknowledgement(sessionId = workerOneSession, org = configInput.orgId) {
	return Response.json({ session_id: sessionId, org_id: org, detail: "provider-detail" });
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

describe("the scoped Devin message transport adapter", () => {
	it("requires explicit opt-in and exactly two distinct immutable allowlisted bindings", () => {
		expect(readDevinMessageSenderConfig(JSON.stringify(configInput))).toEqual(configInput);
		expect(Object.isFrozen(config)).toBe(true);
		expect(Object.isFrozen(config.sessions)).toBe(true);
		expect(Object.isFrozen(config.sessions[0])).toBe(true);
		expect(() => {
			(config.sessions as unknown as unknown[]).push(config.sessions[0]);
		}).toThrow();
		for (const bad of [
			{ ...configInput, enabled: false },
			{ ...configInput, enabled: undefined },
			{ ...configInput, sessions: configInput.sessions.slice(0, 1) },
			{
				...configInput,
				sessions: [configInput.sessions[0], configInput.sessions[0]],
			},
		]) {
			expect(readDevinMessageSenderConfig(JSON.stringify(bad))).toBeNull();
		}
	});

	it("uses the canonical receipt line shared with provider history exactly once", () => {
		expect(devinDispatchReceiptLine(dispatchId)).toBe(receiptLine);
		expect(readDevinDispatchReceipt(dispatch.message)).toBe(dispatchId);
		for (const message of [
			dispatchId,
			`${dispatch.message}\n${dispatchId}`,
			`${dispatch.message}\n${receiptLine}`,
			`${dispatch.message}\nGW-DISPATCH-RECEIPT ${otherDispatchId}`,
			`${dispatch.message}\nGW-DISPATCH-RECEIPT malformed`,
			`x${receiptLine}`,
			`${dispatch.message}\nxx${dispatchId}yy`,
		]) {
			expect(readDevinDispatchReceipt(message), message).not.toBe(dispatchId);
		}
	});

	it("makes no provider request when disabled, unauthenticated or outside the exact scope", async () => {
		const cases: [string, typeof config | null, string | undefined, unknown][] = [
			["disabled", null, token, dispatch],
			["missing credential", config, undefined, dispatch],
			["wrong organization", config, token, { ...dispatch, orgId: "org-other123456" }],
			["wrong binding", config, token, { ...dispatch, bindingId: "worker-three" }],
			[
				"missing receipt line",
				config,
				token,
				{ ...dispatch, message: "Continue the claimed task." },
			],
			["incidental dispatch id", config, token, { ...dispatch, message: dispatchId }],
			[
				"repeated canonical line",
				config,
				token,
				{ ...dispatch, message: `${dispatch.message}\n${receiptLine}` },
			],
			[
				"different canonical line",
				config,
				token,
				{ ...dispatch, message: `${dispatch.message}\nGW-DISPATCH-RECEIPT ${otherDispatchId}` },
			],
			[
				"incidental id beside receipt",
				config,
				token,
				{ ...dispatch, message: `${dispatch.message}\n${dispatchId}` },
			],
			[
				"embedded incidental id beside receipt",
				config,
				token,
				{ ...dispatch, message: `${dispatch.message}\nxx${dispatchId}yy` },
			],
			["malformed dispatch id", config, token, { ...dispatch, dispatchId: "not-a-receipt" }],
			["overlong dispatch id", config, token, { ...dispatch, dispatchId: `dsp_${"a".repeat(64)}` }],
			["empty message", config, token, { ...dispatch, message: "" }],
		];
		for (const [name, candidateConfig, candidateToken, candidate] of cases) {
			const { calls, fetcher } = fakeFetch(() => acknowledgement());
			const outcome = await sendPreparedDevinMessage(
				candidate,
				candidateConfig,
				candidateToken,
				fetcher,
			);
			expect(outcome.kind, name).toBe("refused");
			expect(calls, name).toHaveLength(0);
		}
	});

	it("revalidates exactly two pins at the exported network boundary", async () => {
		const third = { bindingId: "worker-three", sessionId: workerThreeSession };
		for (const candidate of [
			{ ...config, sessions: [config.sessions[0]] },
			{ ...config, sessions: [...config.sessions, third] },
		] as unknown as DevinMessageSenderConfig[]) {
			const { calls, fetcher } = fakeFetch(() => acknowledgement());
			const outcome = await sendPreparedDevinMessage(dispatch, candidate, token, fetcher);
			expect(outcome).toEqual({ kind: "refused", reason: "disabled" });
			expect(calls).toHaveLength(0);
		}
	});

	it("pins the exact request and acknowledgment identity before awaiting the provider", async () => {
		const mutatedOrg = "org-mutated123456";
		for (const [name, acknowledgment, expected] of [
			[
				"mutated target acknowledgment",
				() => acknowledgement(workerThreeSession, mutatedOrg),
				{ kind: "ambiguous", reason: "unexpected_response" },
			],
			[
				"original target acknowledgment",
				() => acknowledgement(workerOneSession, configInput.orgId),
				{ kind: "sent", dispatchId },
			],
		] as const) {
			const mutableConfig = JSON.parse(JSON.stringify(configInput)) as {
				enabled: true;
				orgId: string;
				sessions: { bindingId: string; sessionId: string }[];
			};
			let resolveResponse: ((response: Response) => void) | undefined;
			const pendingResponse = new Promise<Response>((resolve) => {
				resolveResponse = resolve;
			});
			const { calls, fetcher } = fakeFetch(() => pendingResponse);
			const pendingSend = sendPreparedDevinMessage(dispatch, mutableConfig, token, fetcher);
			expect(calls, name).toHaveLength(1);
			expect(calls[0]?.url, name).toContain(workerOneSession);

			mutableConfig.orgId = mutatedOrg;
			const first = mutableConfig.sessions[0];
			if (!first) throw new Error("fixture binding missing");
			first.sessionId = workerThreeSession;
			resolveResponse?.(acknowledgment());

			expect(await pendingSend, name).toEqual(expected);
			expect(calls, name).toHaveLength(1);
		}
	});

	it("uses one scoped v3 message POST with only the prepared message and no redirect", async () => {
		const sensitiveProviderBody = "provider-internal-detail-must-not-leak";
		const { calls, fetcher } = fakeFetch(() =>
			Response.json({
				session_id: workerOneSession,
				org_id: configInput.orgId,
				secret: sensitiveProviderBody,
			}),
		);
		const outcome = await sendPreparedDevinMessage(dispatch, config, token, fetcher);

		expect(outcome).toEqual({ kind: "sent", dispatchId });
		expect(calls).toHaveLength(1);
		const call = calls[0];
		expect(call?.url).toBe(
			`https://api.devin.ai/v3/organizations/org-fixture123456/sessions/devin-${"a".repeat(32)}/messages`,
		);
		expect(call?.url).not.toBe(`https://api.devin.ai/v3/organizations/org-fixture123456/sessions`);
		expect(call?.init?.method).toBe("POST");
		expect(call?.init?.redirect).toBe("manual");
		expect(call?.init?.headers).toMatchObject({
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		});
		expect(JSON.parse(String(call?.init?.body))).toEqual({ message: dispatch.message });
		expect(String(call?.init?.body)).not.toContain("attachment_urls");
		expect(String(call?.init?.body)).not.toContain("message_as_user_id");
		const serialized = JSON.stringify(outcome);
		expect(serialized).not.toContain(token);
		expect(serialized).not.toContain(sensitiveProviderBody);
		expect(serialized).not.toContain(configInput.sessions[0]?.sessionId ?? "missing");
	});

	it("accepts only a bounded 200 acknowledgment for the exact session and organization", async () => {
		const largeValidJson = JSON.stringify({
			session_id: workerOneSession,
			org_id: configInput.orgId,
			padding: "x".repeat(70_000),
		});
		for (const [name, response] of [
			["empty", () => new Response("", { status: 200 })],
			["malformed", () => new Response("{", { status: 200 })],
			["html", () => new Response("<html>ok</html>", { status: 200 })],
			["missing target", () => Response.json({})],
			["mismatched session", () => acknowledgement(workerTwoSession, configInput.orgId)],
			["mismatched organization", () => acknowledgement(workerOneSession, "org-other123456")],
			["oversized", () => new Response(largeValidJson, { status: 200 })],
		] as const) {
			const { calls, fetcher } = fakeFetch(response);
			const outcome = await sendPreparedDevinMessage(dispatch, config, token, fetcher);
			expect(outcome, name).toEqual({ kind: "ambiguous", reason: "unexpected_response" });
			expect(calls, name).toHaveLength(1);
		}
	});

	it("returns ambiguous outcomes after exactly one fetch and never retries uncertain transport", async () => {
		for (const respond of [
			() => new Response("provider failure", { status: 503 }),
			() => new Response("rate limited", { status: 429 }),
			() => new Response("redirect", { status: 302 }),
			() => {
				throw new Error("network detail must not leak");
			},
		]) {
			const { calls, fetcher } = fakeFetch(respond);
			const outcome = await sendPreparedDevinMessage(dispatch, config, token, fetcher);
			expect(outcome.kind).toBe("ambiguous");
			expect(devinMessageSendIsUncertain(outcome)).toBe(true);
			expect(calls).toHaveLength(1);
			expect(JSON.stringify(outcome)).not.toContain("network detail must not leak");
		}
	});

	it("classifies definite provider refusals without reading or retaining their bodies", async () => {
		const { calls, fetcher } = fakeFetch(
			() => new Response("provider-detail-must-not-leak", { status: 422 }),
		);
		const outcome = await sendPreparedDevinMessage(dispatch, config, token, fetcher);
		expect(outcome).toEqual({ kind: "rejected", status: 422 });
		expect(calls).toHaveLength(1);
		expect(JSON.stringify(outcome)).not.toContain("provider-detail-must-not-leak");
	});
});
