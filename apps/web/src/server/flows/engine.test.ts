import type { FlowDefinition, FlowRunDetail } from "@gateweave/agents-model";
import { FLOW_LIMITS, flowDefinition } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { describe, expect, it } from "vitest";
import { type Agents, type DurableStep, type FlowRegistry, type Track, walkFlow } from "./engine";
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
		admitFlowTask: () => ({ status: "refused", message: "No agent here" }),
		getRun: () => null,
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
		// As it will be sent: what came from outside cannot leave its place in the address.
		expect(asked[0]).toContain("https://api.example.com/items/a%2F..%2Fb");
		expect(asked[0]).not.toContain(SECRET);
	});
});

describe("a flow's agent step", () => {
	const draft = {
		id: "draft",
		kind: "agent",
		agentId: "agent-1",
		prompt: "Write a note about {{input.title}}",
	};
	const use = { ...post, headers: [], body: '{"note":"{{steps.draft.text}}"}' };

	/** A registry and its conversations, where a step has one run, as `admitFlowTask` keeps it. */
	function agency(steps: object[], ends: object[], answer: string | null = "The note") {
		const held = registry(definition(...steps));
		const begun: string[] = [];
		const looks = [...ends];
		let started = false;
		held.registry.admitFlowTask = () =>
			started
				? { status: "duplicate", runId: "agent-run-1" }
				: { status: "start", conversationId: "conversation-1" };
		held.registry.getRun = () =>
			({ conversationId: "conversation-1", error: null, ...looks.shift() }) as never;
		const agents: Agents = {
			begin: async (_conversation, message) => {
				begun.push(message);
				started = true;
				return { runId: "agent-run-1" };
			},
			answer: async () => answer,
		};
		return { ...held, agents, begun };
	}
	const running = { status: "running" };

	it("waits asleep for its run, and hands the answer on", async () => {
		const made = agency([draft, use], [running, running, { status: "succeeded" }]);
		const net = network(() => new Response("ok"));
		const walk = durable();
		await walkFlow("run-1", walk.step, made.registry, net.network, undefined, made.agents);
		expect(walk.slept).toEqual(["wait for draft 1", "wait for draft 2", "wait for draft 3"]);
		expect(made.ended[0]).toEqual([
			"draft",
			"succeeded",
			'{"text":"The note","runId":"agent-run-1"}',
			undefined,
		]);
		expect(net.calls[0]?.init.body).toBe('{"note":"The note"}');
		expect(made.begun).toHaveLength(1);
		expect(made.begun[0]).toContain("Write a note about [data: input.title]");
	});

	it("begins one run over a restart, and over an answer lost on the way", async () => {
		const made = agency([draft], [running, { status: "succeeded" }]);
		const first = durable(undefined, "record draft");
		await expect(
			walkFlow("run-1", first.step, made.registry, undefined, undefined, made.agents),
		).rejects.toThrow(Crash);
		// The start happened, and Workflows never heard of it.
		first.kept.delete("start draft");
		await walkFlow(
			"run-1",
			durable(first.kept).step,
			made.registry,
			undefined,
			undefined,
			made.agents,
		);
		expect(made.begun).toHaveLength(1);
		expect(made.ended.at(-1)).toEqual(["run", "succeeded"]);
	});

	it.each([
		[{ status: "failed", error: "The model refused the key" }, "The model refused the key"],
		[{ status: "stopped" }, "The agent's run was stopped"],
		[{ status: "interrupted" }, "The agent's run was cut short"],
		[{ status: "succeeded", conversationId: null }, "The agent's answer was deleted"],
	])("fails with a reason when its run ended as %o", async (end, reason) => {
		const made = agency([draft, use], [end]);
		const net = network(() => new Response("ok"));
		await walkFlow("run-1", durable().step, made.registry, net.network, undefined, made.agents);
		expect(made.ended).toEqual([
			["draft", "failed", '{"runId":"agent-run-1"}', reason],
			["run", "failed"],
		]);
		expect(net.calls).toEqual([]);
	});

	it("fails with the reason a run was not begun for", async () => {
		const closed = agency([draft], []);
		closed.registry.admitFlowTask = () => ({ status: "limited", retryAfter: 9, message: "Later" });
		await walkFlow("run-1", durable().step, closed.registry, undefined, undefined, closed.agents);
		expect(closed.ended[0]).toEqual(["draft", "failed", undefined, "Later"]);
		expect(closed.begun).toEqual([]);

		const paused = agency([draft], []);
		paused.agents.begin = async () => ({ runId: null, error: "This agent is paused" });
		await walkFlow("run-1", durable().step, paused.registry, undefined, undefined, paused.agents);
		expect(paused.ended[0]).toEqual(["draft", "failed", undefined, "This agent is paused"]);
	});

	it("gives up on a run that never ends", async () => {
		const made = agency([draft], Array(500).fill(running));
		const walk = durable();
		await walkFlow("run-1", walk.step, made.registry, undefined, undefined, made.agents);
		expect(walk.slept.length).toBeLessThan(60);
		expect(made.ended[0]?.[3]).toBe("The agent's run did not end in time");
	});

	it("keeps so much of a long answer, and says it was cut", async () => {
		const long = "x".repeat(FLOW_LIMITS.agentAnswer + 1);
		const made = agency([draft], [{ status: "succeeded" }], long);
		await walkFlow("run-1", durable().step, made.registry, undefined, undefined, made.agents);
		const kept = JSON.parse(String(made.ended[0]?.[2]));
		expect(kept.text).toHaveLength(FLOW_LIMITS.agentAnswer);
		expect(kept.cut).toBe(true);
	});

	it("is told no secret an answer repeated, however it was written", async () => {
		const secret = 'pa"ss/word';
		const ask = { ...draft, prompt: "Read {{steps.send.body}}" };
		const made = agency([post, ask], [{ status: "succeeded" }]);
		made.registry.flowSecret = () => ({ value: secret });
		const net = network(
			() =>
				new Response(`${secret} ${JSON.stringify({ secret })} ?k=${encodeURIComponent(secret)}`),
		);
		await walkFlow("run-1", durable().step, made.registry, net.network, undefined, made.agents);
		expect(made.begun[0]).toContain("[secret]");
		expect(made.begun[0]).not.toMatch(/ss(\/|%2F)word/);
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

it("says in words for a person that a request's server was not found", async () => {
	const { network: known } = network(() => new Response("ok"));
	const resolve = () => Promise.reject(new Error("queryA ENOTFOUND gone.example.com"));
	const request = {
		method: "GET" as const,
		url: "https://gone.example.com/a",
		headers: [],
		timeoutSeconds: 5,
	};
	await expect(sendFlowRequest(request, { ...known, resolve })).rejects.toThrow(
		"No server was found at gone.example.com",
	);
});
