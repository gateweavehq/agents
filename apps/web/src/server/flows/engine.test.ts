import type { FlowDefinition, FlowRunDetail } from "@gateweave/agents-model";
import { flowDefinition } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { describe, expect, it } from "vitest";
import { type DurableStep, type FlowRegistry, type Track, walkFlow } from "./engine";
import { type Network, sendFlowRequest } from "./http";

const SECRET = "s3cret-value";

const definition = (...steps: object[]): FlowDefinition =>
	zodParse(flowDefinition, { format: 1, name: "A flow", trigger: { kind: "manual" }, steps });

const post = {
	id: "send",
	kind: "http",
	method: "POST",
	url: "https://api.example.com/items/{{input.id}}",
	headers: [{ name: "Authorization", value: { secret: { envSetId: "set", name: "KEY" } } }],
	body: '{"title":"{{input.title}}"}',
};

interface Call {
	url: string;
	init: RequestInit;
}

function network(answer: (call: Call) => Response, addresses = ["93.184.216.34"]) {
	const calls: Call[] = [];
	const made: Network = {
		resolve: async () => addresses,
		fetch: async (url, init) => {
			calls.push({ url, init });
			return answer({ url, init });
		},
	};
	return { calls, network: made };
}

/** Durable steps as Workflows keeps them: a finished one gives its result back, not run again. */
function durable(kept = new Map<string, unknown>(), crashBefore?: string) {
	const slept: string[] = [];
	const step: DurableStep = {
		async do(name, _config, run) {
			if (name === crashBefore) throw new Crash();
			if (!kept.has(name)) kept.set(name, await run());
			return kept.get(name) as never;
		},
		async sleep(name) {
			slept.push(name);
		},
		async waitForEvent() {
			throw new Error("timeout");
		},
	};
	return { step, kept, slept };
}
class Crash extends Error {}

function registry(flow: FlowDefinition, answer: "approved" | "expired" = "approved") {
	const ended: unknown[][] = [];
	const asked: string[] = [];
	const made: FlowRegistry = {
		getFlowRun: () =>
			({ input: '{"id":"a/../b","title":"x\\"y"}', definition: flow }) as FlowRunDetail,
		beginFlowStep: () => true,
		endFlowStep: (_run, id, end) => {
			ended.push([id, end.state, end.result, end.error]);
		},
		endFlowRun: (_run, state) => {
			ended.push(["run", state]);
		},
		requestFlowApproval: (_run, _step, action) => {
			asked.push(action);
			return { state: "pending", expiresAt: 1 } as never;
		},
		closeFlowApproval: () => ({ state: answer, decidedBy: "ada" }) as never,
		flowSecret: () => ({ value: SECRET }),
		flowServer: () => ({ name: "Track" }) as never,
	};
	return { registry: made, ended, asked };
}

describe("a flow's walk", () => {
	it("sends once over a restart between two steps", async () => {
		const flow = definition(post, { id: "pause", kind: "wait", seconds: 5 });
		const { registry: held } = registry(flow);
		const net = network(() => new Response("ok"));
		const first = durable(undefined, "begin pause");
		// The crash is not a step's failure: it stops the walk where it is.
		await expect(walkFlow("run-1", first.step, held, net.network)).rejects.toThrow(Crash);
		const second = durable(first.kept);
		await walkFlow("run-1", second.step, held, net.network);
		expect(net.calls).toHaveLength(1);
		expect(second.slept).toEqual(["wait pause"]);
	});

	it("keeps values from outside in their place, and the secret out of every record", async () => {
		const { registry: held, ended } = registry(definition(post));
		const net = network(() => new Response(`you sent ${SECRET}`));
		const walk = durable();
		await walkFlow("run-1", walk.step, held, net.network);
		const [call] = net.calls;
		expect(call?.url).toBe("https://api.example.com/items/a%2F..%2Fb");
		expect(call?.init.body).toBe('{"title":"x\\"y"}');
		expect(call?.init.headers).toEqual([
			["Authorization", SECRET],
			["Idempotency-Key", "flow-run-1-send"],
		]);
		expect(JSON.stringify([ended, [...walk.kept.values()]])).not.toContain(SECRET);
		expect(ended.at(-1)).toEqual(["run", "succeeded"]);
	});

	it("fails the step and the run on a refusal, and goes no further", async () => {
		const flow = definition(post, { id: "later", kind: "wait", seconds: 5 });
		const { registry: held, ended } = registry(flow);
		const net = network(() => new Response("no", { status: 500 }));
		const walk = durable();
		await walkFlow("run-1", walk.step, held, net.network);
		expect(ended.map(([id, state]) => [id, state])).toEqual([
			["send", "failed"],
			["run", "failed"],
		]);
		expect(walk.slept).toEqual([]);
	});

	it("shows the exact send to approve, and does not send unanswered", async () => {
		const flow = definition({ id: "ok", kind: "approval", message: "Send?" }, post);
		const { registry: held, ended, asked } = registry(flow, "expired");
		const net = network(() => new Response("ok"));
		await walkFlow("run-1", durable().step, held, net.network);
		expect(net.calls).toEqual([]);
		expect(ended.at(-1)).toEqual(["run", "stopped"]);
		expect(asked[0]).toContain("https://api.example.com/items/a/../b");
		expect(asked[0]).not.toContain(SECRET);
	});
});

describe("a flow's issue steps", () => {
	const create = {
		id: "file",
		kind: "create_issue",
		serverId: "track",
		team: "ENG",
		title: "Release {{input.title}}",
	};
	const note = {
		id: "note",
		kind: "update_issue",
		serverId: "track",
		issue: "{{steps.file.key}}",
		status: "done",
		comment: "Filed",
	};

	it("write with one key over a lost answer, and read the new issue's key", async () => {
		const { registry: held, ended } = registry(definition(create, note));
		const calls: [string, Record<string, string>][] = [];
		const track: Track = async (_server, tool, args) => {
			calls.push([tool, args]);
			if (calls.length === 1) throw new Error("Bearer leaked-key");
			return { result: { key: "ENG-7" } };
		};
		const walk = durable();
		// Workflows asks a keyed step again; here the walk is run again, as after a restart.
		await walkFlow("run-1", walk.step, held, undefined, track);
		expect(JSON.stringify(ended)).not.toContain("leaked-key");
		ended.length = 0;
		walk.kept.delete("record file");
		walk.kept.delete("end the run");
		await walkFlow("run-1", walk.step, held, undefined, track);
		expect(calls.map(([tool]) => tool)).toEqual([
			"create_issue",
			"create_issue",
			"update_issue",
			"add_comment",
		]);
		expect(calls[0]?.[1]).toEqual(calls[1]?.[1]);
		expect(calls[1]?.[1]).toMatchObject({ idempotencyKey: "flow-run-1-file" });
		expect(calls[2]?.[1]).toEqual({ key: "ENG-7", status: "done" });
		expect(ended.at(-1)).toEqual(["run", "succeeded"]);
	});

	it("fail the step with what Track refused", async () => {
		const { registry: held, ended } = registry(definition(create));
		await walkFlow("run-1", durable().step, held, undefined, async () => ({
			refused: "Track refused create_issue: No such team",
		}));
		expect(ended).toEqual([
			["file", "failed", undefined, "Track refused create_issue: No such team"],
			["run", "failed"],
		]);
	});
});

describe("a flow's request", () => {
	const get = (url: string) => ({
		method: "GET" as const,
		url,
		headers: [["X-Own", "1"]] as [string, string][],
		timeoutSeconds: 30,
	});

	it("reaches no private or local address", async () => {
		const net = network(() => new Response("in"));
		for (const url of [
			"https://127.0.0.1/",
			"https://10.0.0.8/",
			"https://169.254.169.254/latest",
			"https://[::1]/",
			"https://localhost/",
			"http://example.com/",
		]) {
			await expect(sendFlowRequest(get(url), net.network), url).rejects.toThrow();
		}
		const inward = network(() => new Response("in"), ["10.1.2.3"]);
		await expect(
			sendFlowRequest(get("https://inward.example.com/"), inward.network),
		).rejects.toThrow("not a public address");
		expect([...net.calls, ...inward.calls]).toEqual([]);
	});

	it("checks a redirect's address too, and takes no header across origins", async () => {
		const to = (location: string) =>
			network(({ url }) =>
				url === "https://a.example.com/"
					? new Response(null, { status: 302, headers: { location } })
					: new Response("there"),
			);
		const inward = to("https://127.0.0.1/admin");
		await expect(sendFlowRequest(get("https://a.example.com/"), inward.network)).rejects.toThrow(
			"not a public address",
		);
		expect(inward.calls).toHaveLength(1);

		const away = to("https://b.example.com/");
		await sendFlowRequest(get("https://a.example.com/"), away.network);
		expect(away.calls[1]?.init.headers).toEqual([]);
		await expect(
			sendFlowRequest(
				{ ...get("https://a.example.com/"), method: "POST" },
				to("https://b.example.com/").network,
			),
		).rejects.toThrow("redirect");
	});

	it("keeps at most 64 KB of the answer", async () => {
		const net = network(() => new Response("x".repeat(100_000)));
		const answer = await sendFlowRequest(get("https://a.example.com/"), net.network);
		expect(answer.body).toHaveLength(64 * 1024);
	});
});
