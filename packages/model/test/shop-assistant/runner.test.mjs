import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import file from "./cases.json" with { type: "json" };

const script = fileURLToPath(
	new URL("../../../../scripts/evaluate-shop-assistant.mjs", import.meta.url),
);

async function run(args, refuse) {
	const calls = [];
	const server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);
		calls.push({ path: req.url, auth: req.headers.authorization, body });
		if (calls.length === refuse) {
			res.writeHead(401).end("private error");
			return;
		}
		res.end(
			JSON.stringify({
				choices: [{ message: { content: "Yes, Old Town", extra: "private" } }],
				usage: { prompt_tokens: 100, completion_tokens: 10 },
			}),
		);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		const host = `http://127.0.0.1:${server.address().port}`;
		const child = spawn(process.execPath, [script, ...args], {
			env: {
				OPENAI_BASE_URL: `${host}/v1`,
				OPENAI_MODEL: "gpt-5-mini",
				OPENAI_API_KEY: "fake-model-key",
				POSTHOG_AI_HOST: host,
				POSTHOG_AI_PROJECT_TOKEN: "fake-project-token",
			},
		});
		let output = "";
		for (const stream of [child.stdout, child.stderr]) {
			stream.setEncoding("utf8").on("data", (chunk) => {
				output += chunk;
			});
		}
		const [code] = await once(child, "close");
		expect(output).not.toMatch(/fake-model-key|fake-project-token|private/);
		return { calls, code, output };
	} finally {
		server.close();
	}
}

it("sends the 30 questions and links every check to its generation", async () => {
	const { calls, code, output } = await run(["--posthog"]);
	expect(code).toBe(1);
	expect(output).toContain("/30 passed");
	expect(output).not.toContain("Old Town");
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
		const trace = generation.body.properties.$ai_trace_id;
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
		expect(metrics.at(-1).body.properties).toMatchObject({
			$ai_metric_name: "canary",
			$ai_metric_value: "1",
		});
	}
	expect(traces.size).toBe(30);
	expect(calls).toHaveLength(0);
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
	expect(preview.output).toContain(file.cases[0].question);
	expect(await run(["other.json"])).toMatchObject({ calls: [], code: 2 });
});

it.each([1, 2, 3])("stops immediately on a refusal at request %i", async (index) => {
	const { calls, code, output } = await run(["--posthog"], index);
	expect(calls).toHaveLength(index);
	expect(code).toBe(2);
	expect(output).toContain("401");
});
