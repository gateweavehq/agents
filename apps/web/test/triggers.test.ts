import { createHmac } from "node:crypto";
import type { TriggerInput } from "@gateweave/agents-model";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { type RegistryStub, startAgents } from "./agents-worker";
import { FakeModels } from "./fake-models";
import { callServerFn } from "./server-fn";
import { fromWorkerOn, PAST_THE_LIMIT, whileJunkGoesOn } from "./workers";

const origin = "https://agents.test";
const KEY = "sk-ant-api03-correct-horse-battery";
const EVENT = JSON.stringify({ type: "issue.created", data: { title: "Login fails" } });
const RELEASE_REPO = "gateweave-fixture/mmo-71";
function release(tag: string) {
	return JSON.stringify({
		type: "release.published",
		data: {
			repo: RELEASE_REPO,
			tag,
			product: "Gateweave Agents",
			url: `https://github.com/${RELEASE_REPO}/releases/tag/${tag}`,
			image: "https://gateweave.com/og/agents.png",
			changelog: "Synthetic release",
		},
	});
}

const models = new FakeModels({ [KEY]: { provider: "anthropic", models: ["claude-sonnet-5-5"] } });

let agents: Awaited<ReturnType<typeof startAgents>>;
let trackReceiver: ((request: Request) => Promise<Response>) | undefined;

beforeAll(async () => {
	agents = await startAgents(origin, {
		models,
		hosts: {
			"track-staging.gateweave.com": (request) =>
				trackReceiver?.(request) ?? new Response(null, { status: 502 }),
		},
	});
});

afterAll(async () => {
	await agents?.dispose();
});

/** A workspace with an agent, Triager, a key for its provider, and a trigger for Triager. */
async function workspace(
	slug: string,
	trigger: Partial<TriggerInput> = {},
	workersAiModel?: string,
) {
	const owner = await signUp(agents, origin, `ada-${slug}`);
	const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
	const registry = await agents.registry(workspaceId);
	const agent = await registry.createAgent({
		name: "Triager",
		description: null,
		provider: workersAiModel ? "workers-ai" : "anthropic",
		model: workersAiModel ?? "claude-sonnet-5-5",
		instructions: null,
	});
	if (!workersAiModel) await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const made = await registry.createTrigger(
		{
			name: "New issues",
			prompt: "Triage this issue: {{data.title}}",
			target: { kind: "agent", agentId: agent.id },
			...trigger,
		},
		owner.userId,
	);
	if ("status" in made) throw new Error(made.message);
	const url = `${origin}/api/triggers/${workspaceId}/${made.trigger.id}`;
	return { owner, workspaceId, registry, agentId: agent.id, url, ...made };
}

/** Posts an event to a trigger as a Standard Webhooks sender does, signed with `secret`. */
function post(
	url: string,
	secret: string,
	{
		id = crypto.randomUUID(),
		body = EVENT,
		wireBody,
		signature = "",
		headers = {},
	}: {
		id?: string;
		body?: string;
		wireBody?: string;
		signature?: string;
		headers?: Record<string, string>;
	} = {},
) {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const mac = createHmac("sha256", Buffer.from(secret.slice("whsec_".length), "base64"))
		.update(`${id}.${timestamp}.${body}`)
		.digest("base64");
	return agents.fetch(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"webhook-id": id,
			"webhook-timestamp": timestamp,
			"webhook-signature": signature || `v1,${mac}`,
			...headers,
		},
		body: wireBody ?? body,
	});
}

/** The run once the runtime has reported how it ended, which comes after the gateway answers. */
async function settled(registry: RegistryStub, runId: string) {
	for (let attempt = 0; attempt < 100; attempt++) {
		const run = await registry.getRun(runId);
		if (run && run.status !== "running") return run;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("The run did not end");
}

async function page(path: string, cookie: string) {
	const response = await agents.fetch(`${origin}${path}`, { headers: { cookie } });
	expect(response.status).toBe(200);
	// React separates adjacent text nodes with comments.
	return (await response.text()).replaceAll("<!-- -->", "");
}

/**
 * Multi-restart fixture budget. The four heavy cases below restart the whole
 * Miniflare runtime five to ten times (each `setOptions` is a full workerd
 * teardown and rebuild) and settle several real runs; measured in isolation on a
 * small cloud workspace they take 10-22s of the shared 30s budget, so under the
 * CPU contention of a full verification run they have no headroom at all and
 * time out without anything being wrong. Their workload is the point of the
 * test — restart and persistence assertions are unchanged — so they carry an
 * explicit budget instead of the project default.
 */
const RESTART_FIXTURE_BUDGET = 90_000;

it("starts a run of the agent for each signed event, once", async () => {
	const { owner, registry, url, trigger, secret, agentId } = await workspace("triggers-forge");
	const id = crypto.randomUUID();
	const response = await post(url, secret, { id });
	expect(response.status).toBe(202);
	const { runId } = (await response.json()) as { runId: string };
	expect(await settled(registry, runId)).toMatchObject({
		status: "succeeded",
		startedBy: `trigger:${trigger.id}`,
		triggerName: "New issues",
	});
	const sent = models.requests.find((request) => request.body.includes("Login fails"));
	expect(sent?.body).toContain("Triage this issue: Login fails");

	// The sender retries the event: it is answered, and starts nothing more.
	const retry = await post(url, secret, { id });
	expect(retry.status).toBe(202);
	expect(await retry.json()).toEqual({ runId, duplicate: true });
	expect(await registry.listRuns()).toHaveLength(1);

	// The owner reads the run's conversation on its page, and manages the trigger on the agent's.
	const run = await page(`/triggers-forge/runs/${runId}`, owner.headers.cookie);
	expect(run).toContain("Started by New issues (trigger)");
	expect(run).toContain("Triage this issue: Login fails");
	expect(run).toContain(models.reply);
	expect(run).not.toContain("Open the conversation");
	const agent = await page(`/triggers-forge/agents/${agentId}`, owner.headers.cookie);
	expect(agent).toContain("New issues");
	expect(agent).toContain(url);
	expect(agent).not.toContain(secret);
});

it(
	"keeps an enrolled release fenced across Worker configuration changes",
	async () => {
		const { workspaceId, url, trigger, secret } = await workspace("triggers-release-pilot");
		const other = await workspace("triggers-release-other");
		const ordinary = await workspace("triggers-release-ordinary");
		const body = release("v0.0.0-trk208-web");
		const disabled = await Promise.all([
			post(other.url, other.secret, { body }),
			post(other.url, other.secret, { body }),
		]);
		expect(disabled.map((response) => response.status)).toEqual([202, 202]);
		await agents.restartWith({ AGENTS_RELEASE_PILOT: '{"workspaceId":"incomplete"}' });
		const invalid = await Promise.all([
			post(other.url, other.secret, { body: release("v0.0.0-trk208-invalid") }),
			post(other.url, other.secret, { body: release("v0.0.0-trk208-invalid") }),
		]);
		expect(invalid.map((response) => response.status)).toEqual([202, 202]);
		const scope = {
			workspaceId,
			triggerId: trigger.id,
			repository: RELEASE_REPO,
			flowRevision: "a".repeat(40),
		};
		await agents.restartWith({ AGENTS_RELEASE_PILOT: JSON.stringify(scope) });
		try {
			const ownerId = crypto.randomUUID();
			const aliasId = crypto.randomUUID();
			const accepted = release("v0.0.0-trk208-web-enabled");
			const first = await post(url, secret, { id: ownerId, body: accepted });
			expect(first.status).toBe(202);
			const runId = ((await first.json()) as { runId: string }).runId;
			const duplicate = await post(url, secret, { id: aliasId, body: accepted });
			expect(duplicate.status).toBe(202);
			expect(await duplicate.json()).toEqual({ runId, duplicate: true });
			const wrongEvent = await post(url, secret, { body: EVENT });
			expect(wrongEvent.status).toBe(409);
			const unsigned = await agents.fetch(url, { method: "POST", body });
			expect(unsigned.status).toBe(401);
			const outsideWorkspace = await post(other.url, other.secret, { body });
			expect(outsideWorkspace.status).toBe(202);
			for (const changed of [
				null,
				'{"workspaceId":"incomplete"}',
				JSON.stringify({ ...scope, workspaceId: other.workspaceId, triggerId: other.trigger.id }),
			]) {
				await agents.restartWith({ AGENTS_RELEASE_PILOT: changed });
				for (const id of [ownerId, aliasId, crypto.randomUUID()]) {
					expect((await post(url, secret, { id, body: accepted })).status).toBe(409);
				}
				expect(await (await agents.registry(workspaceId)).listRuns()).toHaveLength(1);
				expect((await post(ordinary.url, ordinary.secret)).status).toBe(202);
			}
			await agents.restartWith({ AGENTS_RELEASE_PILOT: JSON.stringify(scope) });
			const resumed = await post(url, secret, { id: aliasId, body: accepted });
			expect(resumed.status).toBe(202);
			expect(await resumed.json()).toEqual({ runId, duplicate: true });
			expect(await (await agents.registry(workspaceId)).listRuns()).toHaveLength(1);
		} finally {
			await agents.restartWith({ AGENTS_RELEASE_PILOT: null });
		}
	},
	RESTART_FIXTURE_BUDGET,
);

it(
	"runs the authenticated staging release script and keeps its enrollment across restarts",
	async () => {
		const staging = "https://agents-staging.gateweave.com";
		const workerModel = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
		const { workspaceId, url, trigger, secret, owner } = await workspace(
			"triggers-scripted-release",
			{ prompt: "Announce {{data.tag}}" },
			workerModel,
		);
		const ordinary = await workspace("triggers-scripted-control");
		const target = url.replace(origin, staging);
		const registry = () => agents.registry(workspaceId);
		const scope = {
			workspaceId,
			triggerId: trigger.id,
			repository: RELEASE_REPO,
			flowRevision: "agt273.r1",
		};
		const tag = "v0.0.0-agt273-scripted";
		const body = release(tag);
		const historical = release("v0.0.0-agt273-historical");
		const incomplete = release("v0.0.0-agt273-incomplete");
		const deliveryId = crypto.randomUUID();
		const releaseKey = `release:${RELEASE_REPO}@${tag}:linkedin`;
		const linkRequests: unknown[] = [];
		const account = "agt273-test-account";
		const token = "agt273-test-token";
		const provider = {
			WORKERS_AI_TOKEN: token,
			CLOUDFLARE_ACCOUNT_ID: account,
			WORKERS_AI_WORKSPACES: workspaceId,
		};
		const pilot = { ...provider, AGENTS_RELEASE_PILOT: JSON.stringify(scope) };
		const settings = {
			...pilot,
			BETTER_AUTH_URL: `${staging}:443/`,
			AGENTS_RELEASE_PILOT_SCRIPTED: JSON.stringify(scope),
			AGENTS_RELEASE_LINKS: JSON.stringify([
				{ tag, sourceId: "track-source-scripted", secretSlot: "a" },
				{ tag: "v0.0.0-agt273-other-link", sourceId: "track-source-other", secretSlot: "b" },
			]),
			AGENTS_RELEASE_LINK_KEY_A: `gws_${"a".repeat(43)}`,
			AGENTS_RELEASE_LINK_KEY_B: `gws_${"b".repeat(43)}`,
		};
		models.workersAi = { account, token, catalog: [{ name: workerModel, functionCalling: true }] };
		trackReceiver = async (request) => {
			linkRequests.push(await request.json());
			return Response.json({ ok: true });
		};
		const responseRun = async (response: Response) => {
			expect(response.status).toBe(202);
			return ((await response.json()) as { runId: string }).runId;
		};
		try {
			expect(await (await registry()).listProviderKeys()).toEqual([]);
			// Historical pilot rows are ordinary. This completed control proves Workers AI is offered.
			await agents.restartWith(pilot);
			const controlCalls = models.requests.length;
			const historicalId = await responseRun(await post(url, secret, { body: historical }));
			expect(await settled(await registry(), historicalId)).toMatchObject({
				status: "succeeded",
				provider: "workers-ai",
			});
			expect(models.requests.slice(controlCalls)).toEqual([
				expect.objectContaining({ body: expect.stringContaining("v0.0.0-agt273-historical") }),
			]);
			const legacyReplay = await post(url, secret, { body: historical });
			expect(legacyReplay.status).toBe(202);
			expect(await legacyReplay.json()).toEqual({ runId: historicalId, duplicate: true });
			await agents.restartWith({ ...pilot, WORKERS_AI_DAILY_DOLLARS: "0" });
			expect((await post(url, secret, { body: incomplete })).status).toBe(409);
			await (await registry()).setTelemetry(
				{ endpoint: "https://telemetry.test", headers: [] },
				owner.userId,
			);

			const outbound = agents.outbound.length;
			const modelCalls = models.requests.length;
			for (const changed of [
				{ AGENTS_RELEASE_PILOT_SCRIPTED: "" },
				{ AGENTS_RELEASE_PILOT_SCRIPTED: JSON.stringify({ ...scope, flowRevision: "wrong" }) },
				{ BETTER_AUTH_URL: origin },
			]) {
				await agents.restartWith({ ...settings, ...changed });
				expect((await post(target, secret, { body })).status).toBe(409);
			}
			await agents.restartWith(settings);
			expect((await agents.fetch(target, { method: "POST", body })).status).toBe(401);
			expect((await post(target, secret, { body, signature: "v1,invalid" })).status).toBe(401);
			expect((await post(target, secret, { body, wireBody: `\uFEFF${body}` })).status).toBe(401);
			expect(
				(await post(url, secret, { body, headers: { "x-forwarded-host": new URL(staging).host } }))
					.status,
			).toBe(409);
			expect(
				(
					await post(target, secret, {
						body: body.replaceAll(RELEASE_REPO, "gateweave-fixture/wrong"),
					})
				).status,
			).toBe(409);
			for (const ordinaryRelease of [incomplete, historical]) {
				const rejected = await post(target, secret, { body: ordinaryRelease });
				expect(rejected.status).toBe(409);
				expect(await rejected.json()).toEqual({
					error:
						"This release was reserved by the ordinary pilot. Use a fresh release tag for the scripted pilot.",
				});
			}
			expect(await (await registry()).listRuns()).toHaveLength(1);

			const runId = await responseRun(await post(target, secret, { id: deliveryId, body }));
			const run = await settled(await registry(), runId);
			expect(run).toMatchObject({
				status: "succeeded",
				provider: "release-script",
				model: "staging-release-pilot",
				triggerId: trigger.id,
				cost: 0,
				steps: 1,
				inputTokens: 0,
				outputTokens: 0,
				sandboxSeconds: null,
			});
			const conversation = await agents.conversation(workspaceId, run.conversationId ?? "");
			await vi.waitFor(async () =>
				expect(await conversation.transcript()).toContain(
					"The authenticated staging release fixture completed.",
				),
			);
			expect(await conversation.replaySource(runId, 0)).toBeNull();
			expect(await conversation.runTrace(runId)).toEqual([
				expect.objectContaining({
					kind: "model",
					model: "staging-release-pilot",
					status: "ok",
					cost: 0,
					gatewayLogId: null,
				}),
			]);
			await vi.waitFor(async () => {
				expect(await agents.releaseLinkAcknowledged(workspaceId, releaseKey)).toEqual({
					result: true,
				});
			});
			expect(linkRequests).toEqual([
				expect.objectContaining({
					releaseKey,
					agentsRunId: runId,
					flowRevision: scope.flowRevision,
				}),
			]);
			await agents.restartWith(settings);
			const dupe = await post(target, secret, { body });
			expect(dupe.status).toBe(202);
			expect(await dupe.json()).toEqual({ runId, duplicate: true });
			expect(await (await registry()).listRuns()).toHaveLength(2);

			// A real provider offer is still configured after the scripted flag is removed.
			for (const changed of [
				{ AGENTS_RELEASE_PILOT_SCRIPTED: null },
				{ AGENTS_RELEASE_PILOT: null },
				{ BETTER_AUTH_URL: origin },
			]) {
				await agents.restartWith({ ...settings, ...changed });
				expect((await post(target, secret, { body, id: deliveryId })).status).toBe(409);
				expect((await post(target, secret, { body: release("v0.0.0-agt273-fresh") })).status).toBe(
					409,
				);
				expect(await (await registry()).listRuns()).toHaveLength(2);
			}
			await agents.restartWith({ ...settings, AGENTS_DEMO: "1" });
			expect((await post(target, secret, { body })).status).toBe(404);
			expect(await (await registry()).listRuns()).toHaveLength(2);
			expect(models.requests).toHaveLength(modelCalls);
			expect(agents.outbound.slice(outbound)).toEqual([
				"https://track-staging.gateweave.com/api/flows-pilot/ingest",
			]);

			await agents.restartWith(settings);
			const unrelated = await responseRun(await post(ordinary.url, ordinary.secret));
			expect(await settled(await agents.registry(ordinary.workspaceId), unrelated)).toMatchObject({
				status: "succeeded",
				provider: "anthropic",
			});
			expect(models.requests.slice(modelCalls)).toEqual([
				expect.objectContaining({
					body: expect.stringContaining("Triage this issue: Login fails"),
				}),
			]);
		} finally {
			models.workersAi = undefined;
			trackReceiver = undefined;
			await agents.restartWith({});
		}
	},
	RESTART_FIXTURE_BUDGET,
);

it(
	"keeps recognized staging fixtures off fresh provider-backed triggers without scripted scope",
	async () => {
		const staging = "https://agents-staging.gateweave.com";
		const { workspaceId, url, trigger, secret } = await workspace("triggers-unscoped-fixture");
		const target = url.replace(origin, staging);
		const registry = () => agents.registry(workspaceId);
		const scope = {
			workspaceId,
			triggerId: trigger.id,
			repository: RELEASE_REPO,
			flowRevision: "agt273.r1",
		};
		const unrelatedScope = JSON.stringify({ ...scope, workspaceId: "another-workspace" });
		const body = release("v0.0.0-agt273-unscoped");
		const modelCalls = models.requests.length;
		const cases: { destination: string; settings: Record<string, string | null> }[] = [
			{ destination: target, settings: { BETTER_AUTH_URL: origin } },
			{
				destination: target,
				settings: {
					BETTER_AUTH_URL: staging,
					AGENTS_RELEASE_PILOT: "{",
					AGENTS_RELEASE_PILOT_SCRIPTED: "{",
				},
			},
			{
				destination: target,
				settings: {
					BETTER_AUTH_URL: staging,
					AGENTS_RELEASE_PILOT: unrelatedScope,
					AGENTS_RELEASE_PILOT_SCRIPTED: unrelatedScope,
				},
			},
			{
				destination: url,
				settings: {
					BETTER_AUTH_URL: `${staging}:443`,
					AGENTS_RELEASE_PILOT: JSON.stringify(scope),
				},
			},
		];
		try {
			for (const { destination, settings } of cases) {
				await agents.restartWith(settings);
				expect((await post(destination, secret, { body })).status).toBe(409);
				expect(await (await registry()).listRuns()).toEqual([]);
			}
			expect(models.requests).toHaveLength(modelCalls);

			await agents.restartWith({ BETTER_AUTH_URL: `${staging}:443` });
			const generic = await post(url, secret);
			expect(generic.status).toBe(202);
			const { runId } = (await generic.json()) as { runId: string };
			expect(await settled(await registry(), runId)).toMatchObject({
				status: "succeeded",
				provider: "anthropic",
			});
			expect(models.requests.slice(modelCalls)).toEqual([
				expect.objectContaining({
					body: expect.stringContaining("Triage this issue: Login fails"),
				}),
			]);
		} finally {
			await agents.restartWith({});
		}
	},
	RESTART_FIXTURE_BUDGET,
);

it(
	"exposes only exact acknowledged fixture links through the private binding",
	async () => {
		const { workspaceId, url, trigger, secret } = await workspace("triggers-release-links");
		const scope = {
			workspaceId,
			triggerId: trigger.id,
			repository: RELEASE_REPO,
			flowRevision: "agt257.r4",
		};
		const a = { tag: "v0.0.0-agt257-link-a", sourceId: "track-source-a", secretSlot: "a" };
		const b = { tag: "v0.0.0-agt257-link-b", sourceId: "track-source-b", secretSlot: "b" };
		const disabled = { ...a, tag: "v0.0.0-agt257-disabled" };
		const keyOf = ({ tag }: { tag: string }) => `release:${RELEASE_REPO}@${tag}:linkedin`;
		const secretA = `gws_${"a".repeat(43)}`;
		const secretB = `gws_${"b".repeat(43)}`;
		const settings = {
			BETTER_AUTH_URL: "https://agents-staging.gateweave.com",
			AGENTS_RELEASE_PILOT: JSON.stringify(scope),
			AGENTS_RELEASE_PILOT_SCRIPTED: JSON.stringify(scope),
			AGENTS_RELEASE_LINKS: JSON.stringify([a, b]),
			AGENTS_RELEASE_LINK_KEY_A: secretA,
			AGENTS_RELEASE_LINK_KEY_B: secretB,
		};
		const target = url.replace(origin, settings.BETTER_AUTH_URL);
		const requests: {
			url: string;
			method: string;
			authorization: string | null;
			releaseKey: string;
		}[] = [];
		trackReceiver = async (request) => {
			const { releaseKey } = (await request.json()) as { releaseKey: string };
			requests.push({
				url: request.url,
				method: request.method,
				authorization: request.headers.get("authorization"),
				releaseKey,
			});
			if (releaseKey === keyOf(b)) {
				return new Response(null, { status: 307, headers: { location: "https://redirect.test/" } });
			}
			return Response.json({ ok: true });
		};
		const acknowledged = (key: string, workspace = workspaceId) =>
			agents.releaseLinkAcknowledged(workspace, key);
		try {
			await agents.restartWith({
				...settings,
				BETTER_AUTH_URL: origin,
				AGENTS_RELEASE_PILOT_SCRIPTED: null,
				AGENTS_RELEASE_LINKS: JSON.stringify([disabled, b]),
			});
			expect((await post(url, secret, { body: release(disabled.tag) })).status).toBe(202);
			await agents.restartWith({
				...settings,
				AGENTS_RELEASE_LINKS: JSON.stringify([disabled, b]),
			});
			expect(await acknowledged(keyOf(disabled))).toEqual({ result: false });
			await agents.restartWith(settings);
			expect(await acknowledged(keyOf(a))).toEqual({ result: false });
			expect((await post(target, secret, { body: release(a.tag) })).status).toBe(202);
			await vi.waitFor(async () => expect(await acknowledged(keyOf(a))).toEqual({ result: true }));

			expect((await post(target, secret, { body: release(b.tag) })).status).toBe(202);
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(await acknowledged(keyOf(b))).toEqual({ result: false });
			expect(await acknowledged(keyOf(a), "another-workspace")).toEqual({ result: false });
			expect(await acknowledged(`${keyOf(a)}:extra`)).toEqual({ result: false });
			expect(agents.outbound).not.toContain("https://redirect.test/");
			expect(requests).toEqual([
				{
					url: "https://track-staging.gateweave.com/api/flows-pilot/ingest",
					method: "POST",
					authorization: `Bearer ${secretA}`,
					releaseKey: keyOf(a),
				},
				{
					url: "https://track-staging.gateweave.com/api/flows-pilot/ingest",
					method: "POST",
					authorization: `Bearer ${secretB}`,
					releaseKey: keyOf(b),
				},
			]);
			const changes: Record<string, string | null>[] = [
				{ AGENTS_RELEASE_LINKS: null },
				{ AGENTS_RELEASE_LINKS: JSON.stringify([a, { ...b, sourceId: a.sourceId }]) },
				{ AGENTS_RELEASE_LINKS: JSON.stringify([{ ...a, sourceId: "wrong-source" }, b]) },
				{ AGENTS_RELEASE_PILOT: JSON.stringify({ ...scope, flowRevision: "another-revision" }) },
				{ AGENTS_DEMO: "1" },
			];
			for (const changed of changes) {
				await agents.restartWith({ ...settings, ...changed });
				expect(await acknowledged(keyOf(a))).toEqual({ result: false });
			}
			await agents.restartWith(settings);
			expect(await acknowledged(keyOf(a))).toEqual({ result: true });
			expect(await acknowledged(keyOf(b))).toEqual({ result: false });
			expect(requests).toHaveLength(2);
		} finally {
			trackReceiver = undefined;
			await agents.restartWith({});
		}
	},
	RESTART_FIXTURE_BUDGET,
);

it("turns away events that are not signed with the secret, or not for a trigger", async () => {
	const { workspaceId, registry, url, secret } = await workspace("triggers-gate");
	const unsigned = await agents.fetch(url, { method: "POST", body: EVENT });
	expect(unsigned.status).toBe(401);
	const forged = await post(url, secret, { signature: "v1,bm9wZQ==" });
	expect(forged.status).toBe(401);
	const wrong = await post(
		url,
		`whsec_${Buffer.from("another secret, 32 bytes long!!").toString("base64")}`,
	);
	expect(wrong.status).toBe(401);

	const missing = await post(`${origin}/api/triggers/${workspaceId}/no-such-trigger`, secret);
	expect(missing.status).toBe(404);
	const nowhere = await post(url.replace(workspaceId, crypto.randomUUID()), secret);
	expect(nowhere.status).toBe(404);
	const large = await post(url, secret, {
		body: JSON.stringify({ type: "big", data: "x".repeat(70_000) }),
	});
	expect(large.status).toBe(413);

	expect(await registry.listRuns()).toEqual([]);
	const [listed] = await registry.listTriggers();
	expect(listed?.deliveries).toEqual([]);
});

it("takes Track's deliveries while a Worker on another zone sends junk", async () => {
	const { url, secret } = await workspace("triggers-zones");
	const { answer, statuses } = await whileJunkGoesOn(
		() => agents.fetch(url, { method: "POST", headers: fromWorkerOn("junk.example"), body: EVENT }),
		PAST_THE_LIMIT,
		() => post(url, secret, { headers: fromWorkerOn("gateweave.com") }),
	);
	expect(statuses).toContain(429);
	expect(answer.status).toBe(202);
});

it("gives nobody a way out of the limit on deliveries by saying they are a Worker", async () => {
	const { url } = await workspace("triggers-claim");
	const statuses = new Set<number>();
	for (let batch = 0; batch < PAST_THE_LIMIT / 10; batch++) {
		const answers = await Promise.all(
			Array.from({ length: 10 }, (_, sent) =>
				agents.fetch(url, {
					method: "POST",
					headers: {
						"cf-connecting-ip": "203.0.113.70",
						"cf-worker": `zone-${batch}-${sent}.example`,
					},
					body: EVENT,
				}),
			),
		);
		for (const answer of answers) statuses.add(answer.status);
	}
	expect(statuses).toContain(429);
});

it("holds a trigger to its runs a day, telling the sender when to try again", async () => {
	const { registry, url, secret } = await workspace("triggers-cap", { perDay: 1 });
	const first = await post(url, secret);
	expect(first.status).toBe(202);
	const over = await post(url, secret);
	expect(over.status).toBe(429);
	expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(23 * 60 * 60);
	expect(await over.json()).toEqual({ error: "The trigger started its 1 run for the day" });

	// Paused, it takes events and starts nothing.
	const [trigger] = await registry.listTriggers();
	await registry.updateTrigger(trigger?.id ?? "", { active: false });
	const paused = await post(url, secret);
	expect(paused.status).toBe(202);
	expect(await paused.json()).toEqual({ skipped: true });
	expect(await registry.listRuns()).toHaveLength(1);
});

it("starts the lead of a team, with the team's edges", async () => {
	const { owner, workspaceId, registry, agentId } = await workspace("triggers-team");
	const coder = await registry.createAgent({
		name: "Coder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	const team = await registry.createTeam({ name: "Builders", description: null, lead: agentId });
	await registry.setTeamGraph(team.id, {
		lead: agentId,
		members: [
			{ kind: "agent", id: agentId },
			{ kind: "agent", id: coder.id },
		],
		edges: [{ from: agentId, to: coder.id, kind: "delegate" }],
	});
	const made = await registry.createTrigger(
		{ name: "Releases", prompt: "Plan the release", target: { kind: "team", teamId: team.id } },
		owner.userId,
	);
	if ("status" in made) throw new Error(made.message);

	const response = await post(
		`${origin}/api/triggers/${workspaceId}/${made.trigger.id}`,
		made.secret,
	);
	expect(response.status).toBe(202);
	const { runId } = (await response.json()) as { runId: string };
	expect(await settled(registry, runId)).toMatchObject({
		agentName: "Triager",
		teamPath: [team.id],
		triggerName: "Releases",
	});
	const sent = models.requests.find((request) => request.body.includes("Plan the release"));
	expect(sent?.body).toContain("delegate");
});

it("lets only an administrator create a paused receiver for one Mail inbox", async () => {
	const slug = "triggers-mail-setup";
	const { owner, workspaceId, registry, agentId } = await workspace(slug);
	const stranger = await signUp(agents, origin, "unrelated-mail-setup");
	const call = (
		name: string,
		data: Record<string, unknown>,
		person = owner,
		method = "POST" as "POST" | "GET",
	) =>
		callServerFn(agents, origin, name, {
			data: { slug, ...data },
			cookie: person.headers.cookie,
			client: person.headers["cf-connecting-ip"],
			method,
		});
	const pin = { workspaceId: "mail-workspace", mailboxId: "inbox-one" };
	const input = { agentId, name: "Inbox drafts", perDay: 4, mail: pin };
	expect((await call("createMailTrigger", input, stranger)).failed).toBe(true);
	expect((await call("createMailTrigger", { ...input, active: true })).failed).toBe(true);
	expect(
		(await call("createMailTrigger", { ...input, mail: { ...pin, notBefore: 1 } })).failed,
	).toBe(true);

	const start = Date.now();
	const created = await call("createMailTrigger", input);
	expect(created.failed).toBe(false);
	const fullSecret = /whsec_[A-Za-z0-9+/]{32,}={0,2}/;
	expect(created.text).not.toMatch(fullSecret);
	const receiver = (await registry.listTriggers()).find((entry) => entry.mailIngress);
	if (!receiver) throw new Error("Missing paused Mail receiver");
	expect(receiver).toMatchObject({
		name: "Inbox drafts",
		active: false,
		perDay: 4,
		mailIngress: { ...pin, notBefore: expect.any(Number) },
		events: ["message.received"],
	});
	expect(receiver.mailIngress?.notBefore).toBeGreaterThanOrEqual(start);
	const url = `${origin}/api/triggers/${workspaceId}/${receiver.id}`;
	expect(created.text).toContain(url);
	const activate = () => call("updateTrigger", { triggerId: receiver.id, patch: { active: true } });
	expect((await activate()).failed).toBe(true);
	expect((await call("replaceTriggerSecret", { triggerId: receiver.id })).failed).toBe(true);
	const secret = `whsec_${Buffer.alloc(24, 7).toString("base64")}`;
	const install = async () => {
		const updated = await call("replaceTriggerSecret", { triggerId: receiver.id, secret });
		expect(updated.failed).toBe(false);
		expect(updated.text).not.toContain(secret);
	};
	await install();
	expect((await activate()).failed).toBe(false);
	await install();
	expect((await registry.listTriggers()).find((entry) => entry.id === receiver.id)?.active).toBe(
		false,
	);
	expect(
		(await call("getTriggers", { target: { kind: "agent", agentId } }, owner, "GET")).text,
	).not.toMatch(fullSecret);
	expect(await page(`/${slug}/agents/${agentId}`, owner.headers.cookie)).toContain("Inbox drafts");

	const arrivedAt = new Date().toISOString();
	const body = JSON.stringify({
		type: "message.received",
		timestamp: arrivedAt,
		data: {
			workspace: { id: pin.workspaceId },
			mailbox: { id: pin.mailboxId },
			message: { id: crypto.randomUUID(), arrivedAt },
		},
	});
	expect(await (await post(url, secret, { body })).json()).toEqual({ skipped: true });
	expect(await registry.listRuns()).toEqual([]);
});

it("makes and manages a review trigger with no URL and no secret", async () => {
	const slug = "triggers-review";
	const { owner, workspaceId, registry, agentId, url, secret } = await workspace(slug);
	const call = (name: string, data: Record<string, unknown>, method: "GET" | "POST" = "POST") =>
		callServerFn(agents, origin, name, {
			data: { slug, ...data },
			cookie: owner.headers.cookie,
			client: owner.headers["cf-connecting-ip"],
			method,
		});

	// An agent with no sandbox cannot review, and the admin is told so as the trigger is made.
	const refused = await call("createTrigger", {
		trigger: {
			name: "Review pull requests",
			prompt: "Review it",
			target: { kind: "agent", agentId },
			pullRequest: true,
		},
	});
	expect(refused.failed).toBe(true);
	expect(refused.text).toContain("no sandbox");
	const reviewer = await registry.createAgent({
		name: "Reviewer",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
		sandbox: true,
	});

	// Made through the app: nothing in the answer is a URL or a secret.
	const created = await call("createTrigger", {
		trigger: {
			name: "Review pull requests",
			prompt: "Review it",
			target: { kind: "agent", agentId: reviewer.id },
			pullRequest: true,
		},
	});
	expect(created.failed).toBe(false);
	expect(created.text).not.toContain("whsec_");
	expect(created.text).not.toContain("/api/triggers/");
	const review = (await registry.listTriggers()).find((entry) => entry.pullRequest);
	if (!review) throw new Error("The review trigger was not made");
	expect(review).toMatchObject({ name: "Review pull requests", schedule: null, secretStart: "" });
	const reviewUrl = `${origin}/api/triggers/${workspaceId}/${review.id}`;

	// Listed through the app: the webhook has its URL, the review trigger has none.
	const listed = await call("getTriggers", { target: { kind: "agent", agentId } }, "GET");
	expect(listed.failed).toBe(false);
	expect(listed.text).toContain(url);
	expect(listed.text).not.toContain(reviewUrl);

	// It shows on the agent's page without a URL or a secret control.
	const agent = await page(`/${slug}/agents/${reviewer.id}`, owner.headers.cookie);
	expect(agent).toContain("Review pull requests");
	expect(agent).toContain("reviews each pull request an agent of the workspace opens");
	expect(agent).not.toContain(reviewUrl);
	expect(agent).not.toContain(secret);

	// It has no secret to replace, and a webhook to it is not taken, signed or not.
	const replaced = await call("replaceTriggerSecret", { triggerId: review.id });
	expect(replaced.failed).toBe(true);
	expect(replaced.text).toContain("has no secret");
	expect(replaced.text).not.toContain("whsec_");
	expect((await post(reviewUrl, secret)).status).toBe(404);
	expect((await registry.listTriggers()).find((entry) => entry.id === review.id)?.secretStart).toBe(
		"",
	);

	// It is paused and resumed like any other.
	expect(
		(await call("updateTrigger", { triggerId: review.id, patch: { active: false } })).failed,
	).toBe(false);
	expect((await registry.listTriggers()).find((entry) => entry.id === review.id)?.active).toBe(
		false,
	);
	expect((await call("deleteTrigger", { triggerId: review.id })).failed).toBe(false);
	expect((await registry.listTriggers()).some((entry) => entry.id === review.id)).toBe(false);
});

it("makes and manages a scheduled trigger with no URL and no secret", async () => {
	const slug = "triggers-scheduled";
	const { owner, workspaceId, registry, agentId, url, secret } = await workspace(slug);
	const call = (name: string, data: Record<string, unknown>, method: "GET" | "POST" = "POST") =>
		callServerFn(agents, origin, name, {
			data: { slug, ...data },
			cookie: owner.headers.cookie,
			client: owner.headers["cf-connecting-ip"],
			method,
		});

	const created = await call("createTrigger", {
		trigger: {
			name: "Standup",
			prompt: "Sum up changes",
			target: { kind: "agent", agentId },
			schedule: { cron: "0 9 * * 1-5", timeZone: "Europe/Istanbul" },
		},
	});
	expect(created.failed).toBe(false);
	expect(created.text).not.toContain("whsec_");
	expect(created.text).not.toContain("/api/triggers/");
	const scheduled = (await registry.listTriggers()).find((entry) => entry.schedule !== null);
	if (!scheduled) throw new Error("The scheduled trigger was not made");
	expect(scheduled.secretStart).toBe("");
	const scheduledUrl = `${origin}/api/triggers/${workspaceId}/${scheduled.id}`;

	const listed = await call("getTriggers", { target: { kind: "agent", agentId } }, "GET");
	expect(listed.failed).toBe(false);
	expect(listed.text).toContain(url);
	expect(listed.text).not.toContain(scheduledUrl);

	const replaced = await call("replaceTriggerSecret", { triggerId: scheduled.id });
	expect(replaced.failed).toBe(true);
	expect(replaced.text).toContain("has no secret");
	expect((await post(scheduledUrl, secret)).status).toBe(404);
});
