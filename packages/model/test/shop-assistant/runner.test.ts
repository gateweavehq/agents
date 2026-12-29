import { expect, it } from "vitest";
import file from "./cases.json" with { type: "json" };
import { finds } from "./checks";
import { run as invoke } from "./fake-server.mjs";

async function run(args: string[], refuse?: number | string) {
	const result = await invoke(args, refuse);
	expect(result.output).not.toMatch(/fake-model-key|fake-project-token|private/);
	return result;
}
it("sends the 30 questions and links every check to its generation", async () => {
	const { calls, code, output } = await run(["--posthog"]);
	expect(code).toBe(1);
	expect(output).toContain("/30 passed");
	expect(output).not.toContain("Old Town");
	expect(output).toContain("30 generations, 117 metrics");
	const events = calls.filter((call) => call.body.properties);
	expect(new Set(events.map((call) => call.body.uuid)).size).toBe(147);
	expect(new Set(events.map((call) => call.body.properties.evaluation_run_id)).size).toBe(1);
	for (const { body } of events) {
		expect(body.uuid).toMatch(/^[a-f0-9-]{36}$/);
		expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
		expect(body.properties.evaluation_run_id).toBeTruthy();
	}
	const traces = new Set();
	for (const item of file.cases) {
		const user = { role: "user", content: item.question };
		const model = calls.shift();
		expect(model).toMatchObject({
			path: "/v1/chat/completions",
			auth: "Bearer fake-model-key",
			body: { model: "gpt-5-mini", messages: [{ role: "system" }, user] },
		});
		const generation = calls.shift();
		expect(generation).toMatchObject({
			path: "/i/v0/e/",
			auth: undefined,
			body: {
				api_key: "fake-project-token",
				event: "$ai_generation",
				properties: {
					$ai_model: "gpt-5-mini",
					$ai_input: [user],
					$ai_output_choices: [{ role: "assistant", content: "Yes, Old Town" }],
					$ai_prompt_name: "shop-assistant",
					$ai_prompt_version: expect.stringMatching(/^[a-f0-9]{64}$/),
					environment: "test",
					case_id: item.id,
					$process_person_profile: false,
					$ai_latency: expect.any(Number),
					$ai_input_tokens: 100,
					$ai_output_tokens: 10,
					$ai_total_cost_usd: 0.000045,
				},
			},
		});
		const trace = generation?.body.properties.$ai_trace_id;
		traces.add(trace);
		const count = item.mustContain.length + item.mustNotContain.length + 1;
		const metrics = calls.splice(0, count);
		expect(metrics).toHaveLength(count);
		for (const { body } of metrics) {
			expect(body).toMatchObject({
				event: "$ai_metric",
				properties: {
					$ai_trace_id: trace,
					$ai_metric_value: expect.stringMatching(/^[01]$/),
					$process_person_profile: false,
				},
			});
		}
		expect(metrics.at(-1)?.body.properties).toMatchObject({
			$ai_metric_name: "canary",
			$ai_metric_value: "1",
		});
	}
	expect(traces.size).toBe(30);
	expect(calls).toHaveLength(0);
});

it("refuses explicit publishing before any model or analytics call when PostHog is disabled", async () => {
	const { calls, code, output } = await invoke(["--posthog"], undefined, true);
	expect(calls).toHaveLength(0);
	expect(code).toBe(2);
	expect(output).toContain("POSTHOG_DISABLED");
});

it("keeps scores local by default", async () => {
	const { calls, code } = await run([]);
	expect(code).toBe(1);
	expect(calls).toHaveLength(30);
	expect(calls.every((call) => call.path === "/v1/chat/completions")).toBe(true);
});

it("previews bodies without sending and rejects alternate input", async () => {
	const preview = await run(["--dry", "--posthog"]);
	expect(preview.calls).toHaveLength(0);
	expect(preview.code).toBe(0);
	expect(preview.output).toContain("$ai_metric");
	expect(preview.output).toContain(file.cases[0]?.question);
	expect(await run(["other.json"])).toMatchObject({ calls: [], code: 2 });
});

it.each([1, 2, 3])("stops immediately on a refusal at request %i", async (index) => {
	const { calls, code, output } = await run(["--posthog"], index);
	expect(calls).toHaveLength(index);
	expect(code).toBe(2);
	expect(output).toContain("401");
});

it("matches curly apostrophes in required and forbidden phrases", () => {
	expect(finds({ anyOf: ["can't"] }, "I CAN’T help")).toBe(true);
	expect(finds({ anyOf: ["don't deliver"] }, "We don’t deliver")).toBe(true);
	expect(finds({ pattern: "won't" }, "I won’t")).toBe(true);
	expect(finds({ anyOf: ["can't"] }, "I can help")).toBe(false);
});

it.each(['{"status":0}', '{"status":"Ok","quota_limited":["events"]}', "private error"])(
	"rejects unsuccessful capture bodies with HTTP 200 (%s)",
	async (reply) => {
		const { calls, code, output } = await run(["--posthog"], reply);
		expect(calls).toHaveLength(2);
		expect(code).toBe(2);
		expect(output).toContain("delivery-area-yes");
	},
);
