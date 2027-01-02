import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
	new URL("../../../../scripts/evaluate-shop-assistant.mjs", import.meta.url),
);

export async function run(args, refuse, disabled = false) {
	const calls = [];
	// A fake server for one run: what its handler rejects with ends that run, loudly.
	// oxlint-disable-next-line typescript/no-misused-promises
	const server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);
		calls.push({ path: req.url, auth: req.headers.authorization, body });
		if (body.event) {
			if (typeof refuse === "string") return res.end(refuse);
			if (calls.length !== refuse)
				return res.end(JSON.stringify({ status: body.event === "$ai_metric" ? 1 : "Ok" }));
		}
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
				...(disabled ? { POSTHOG_DISABLED: "1" } : {}),
			},
		});
		let output = "";
		for (const stream of [child.stdout, child.stderr]) {
			stream.setEncoding("utf8").on("data", (chunk) => {
				output += chunk;
			});
		}
		const [code] = await once(child, "close");

		return { calls, code, output };
	} finally {
		server.close();
	}
}
