/**
 * Failed check suites on agents' pull requests (AGT-221), the inert part: the admin's opt-in, the
 * receipt a signed suite leaves and the fresh read that judges it. No test may see a turn begin.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { GitHubApp } from "@gateweave/agents-github";
import type { RepositoryInput, RunPullRequestInput } from "@gateweave/agents-model";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RegistryDO } from "../src";

const ADA = "user-ada";
const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
const ACTIONS = 15368;

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());
type Stub = ReturnType<typeof registry>;

afterEach(() => {
	vi.restoreAllMocks();
});

const github = (externalId: string, name: string): RepositoryInput => ({
	provider: "github",
	externalId,
	installationId: "100",
	owner: "acme",
	name,
	defaultBranch: "main",
	private: true,
});

function connect(stub: Stub, token: string) {
	return runInDurableObject(stub, async (instance) => {
		const exposed = instance as unknown as {
			ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
		};
		exposed.ctx.storage.kv.put("check-evidence-connection:100", { token, removed: false });
	});
}

/** A workspace whose repository 7 is connected, with an agent; nothing is opted in. */
async function workspace() {
	const stub = registry();
	await (stub as unknown as { holdAlarms(): Promise<void> }).holdAlarms();
	await stub.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
	const [repositoryId = ""] = await stub.syncRepositories([github("7", "site")]);
	await connect(stub, "nonce-1");
	const agent = await stub.createAgent({
		name: "Builder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
		sandbox: false,
	});
	return { stub, repositoryId, agent };
}

type Workspace = Awaited<ReturnType<typeof workspace>>;

/** A run that left pull request `number` at `HEAD`, reviewed and clean unless told otherwise. */
async function built({ stub, agent }: Workspace, pull: Partial<RunPullRequestInput> = {}) {
	const conversation = (await stub.startConversation(agent.id, ADA))?.id ?? "";
	const begun = await stub.beginTurn(conversation, "Build it");
	if ("status" in begun) throw new Error(begun.message);
	const number = pull.number ?? 12;
	await stub.recordRunPullRequest(begun.runId, {
		repository: "acme/site",
		number,
		url: `https://github.com/acme/site/pull/${number}`,
		repositoryExternalId: "7",
		head: HEAD,
		branch: "agent/work",
		oracle: "clean",
		...pull,
	});
	await stub.finishRun(begun.runId, {
		status: "succeeded",
		error: null,
		steps: 1,
		inputTokens: 1,
		outputTokens: 1,
		cachedInputTokens: 0,
		cost: null,
		endedAt: Date.now(),
	});
}

async function optIn({ stub, repositoryId }: Workspace, enabled = true, name = "test") {
	const observed = await stub.checkContinuationRepository(repositoryId);
	if (!observed) throw new Error("no connection");
	const { settings: _, ...binding } = observed;
	return stub.setCheckContinuation(
		binding,
		{ enabled, checks: [{ appId: ACTIONS, name }], maxTurnsPerPr: 3 },
		ADA,
	);
}

const suite = (stub: Stub, checkSuiteId = "900", connection = "nonce-1", headSha = HEAD) =>
	stub.recordCheckSuite({
		externalId: "7",
		installationId: "100",
		connection,
		checkSuiteId,
		headSha,
		deliveryId: crypto.randomUUID(),
	});

interface GitHubState {
	pull?: { state?: string; sha?: string; ref?: string; head?: number; base?: number } | null;
	run?: { name?: string; app?: number; conclusion?: string | null; status?: string; head?: string };
	status?: number;
	/** What happens in the registry while GitHub answers. */
	during?: () => void;
}

/** GitHub as the fresh read sees it, and the permissions each token was asked with. */
function provider(state: GitHubState = {}) {
	const tokens: unknown[] = [];
	vi.spyOn(GitHubApp.prototype, "repositoryToken").mockImplementation(async (...args) => {
		tokens.push(args);
		return "token";
	});
	const reads: string[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		const url = new URL(String(input instanceof Request ? input.url : input));
		reads.push(url.pathname);
		state.during?.();
		if (state.status) return new Response("no", { status: state.status });
		if (url.pathname === "/repos/acme/site/pulls/12") {
			if (state.pull === null) return new Response("{}", { status: 404 });
			const { state: open = "open", sha = HEAD, ref = "agent/work" } = state.pull ?? {};
			return Response.json({
				state: open,
				head: { sha, ref, repo: { id: state.pull?.head ?? 7 } },
				base: { repo: { id: state.pull?.base ?? 7 } },
			});
		}
		if (/\/check-suites\/\d+\/check-runs$/.test(url.pathname)) {
			const { name = "test", app = ACTIONS, status = "completed", head = HEAD } = state.run ?? {};
			const conclusion = state.run?.conclusion === undefined ? "failure" : state.run.conclusion;
			return Response.json({
				total_count: 1,
				check_runs: [{ name, head_sha: head, status, conclusion, app: { id: app } }],
			});
		}
		return new Response("{}", { status: 500 });
	});
	return { tokens, reads };
}

let storage: DurableObjectStorage | undefined;

/** A key the App's client can import; the tokens themselves are answered by the test. */
const pkcs8 = await crypto.subtle.generateKey(
	{
		name: "RSASSA-PKCS1-v1_5",
		modulusLength: 2048,
		publicExponent: new Uint8Array([1, 0, 1]),
		hash: "SHA-256",
	},
	true,
	["sign", "verify"],
);
const der = new Uint8Array(
	(await crypto.subtle.exportKey("pkcs8", (pkcs8 as CryptoKeyPair).privateKey)) as ArrayBuffer,
);
const PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;

/** Runs the alarm on a server that has the GitHub App, with every queued receipt due. */
function alarm(stub: Stub) {
	return runInDurableObject(stub, async (instance: RegistryDO, state) => {
		state.storage.sql.exec("UPDATE check_receipts SET next_attempt_at = 0");
		const { env: settings } = instance as unknown as { env: Record<string, unknown> };
		const added = { GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY };
		storage = state.storage;
		Object.assign(settings, added);
		try {
			await (instance as unknown as { alarmNow(): Promise<void> }).alarmNow();
		} finally {
			for (const name of Object.keys(added)) delete settings[name];
		}
	});
}

const reasons = async (stub: Stub) =>
	(await stub.listCheckReceipts()).map((receipt) => receipt.reason ?? receipt.status);

async function ready() {
	const made = await workspace();
	await built(made);
	await optIn(made);
	return made;
}

const runCount = async (stub: Stub) => (await stub.listRuns({})).length;

describe("the opt-in", () => {
	it("is off until an admin allows the repository, so a suite leaves nothing", async () => {
		const made = await workspace();
		await built(made);
		expect((await made.stub.checkContinuationRepository(made.repositoryId))?.settings).toBeNull();
		expect(await suite(made.stub)).toBe(false);
		await optIn(made, false);
		expect(await suite(made.stub)).toBe(false);
		expect(await made.stub.listCheckReceipts()).toEqual([]);
	});

	it("makes a new revision at each change and refuses one made against an older", async () => {
		const made = await workspace();
		const before = await made.stub.checkContinuationRepository(made.repositoryId);
		if (!before) throw new Error("no connection");
		const { settings: _, ...binding } = before;
		await optIn(made);
		const after = await made.stub.checkContinuationRepository(made.repositoryId);
		expect(after?.optInRevision).toEqual(expect.any(String));
		expect(after?.settings).toMatchObject({ enabled: true, maxTurnsPerPr: 3 });
		expect(
			await made.stub.setCheckContinuation(
				binding,
				{ enabled: false, checks: [], maxTurnsPerPr: 3 },
				ADA,
			),
		).toBeNull();
	});

	it("ends with the connection it was made on", async () => {
		const made = await ready();
		await connect(made.stub, "nonce-2");
		const now = await made.stub.checkContinuationRepository(made.repositoryId);
		expect(now?.settings?.enabled).toBe(false);
		expect(await suite(made.stub, "900", "nonce-2")).toBe(false);
	});

	it("does not count in another registry than the one it was made in", async () => {
		const made = await ready();
		await suite(made.stub);
		await runInDurableObject(made.stub, (_, state) => {
			state.storage.sql.exec("UPDATE check_continuation_opt_ins SET registry_id = 'another'");
		});
		const { reads } = provider();
		await alarm(made.stub);
		expect(await reasons(made.stub)).toEqual(["connection_changed"]);
		expect(reads).toEqual([]);
		expect(await suite(made.stub, "901")).toBe(false);
	});

	it("skips what was queued under a revision that has changed", async () => {
		const made = await ready();
		await suite(made.stub);
		await optIn(made, true, "lint");
		const { reads } = provider();
		await alarm(made.stub);
		expect(await reasons(made.stub)).toEqual(["opt_in_changed"]);
		expect(reads).toEqual([]);
	});
});

describe("intake", () => {
	it("queues one receipt per suite and head, without reading GitHub", async () => {
		const made = await ready();
		const { reads } = provider();
		expect(await suite(made.stub)).toBe(true);
		expect(await suite(made.stub)).toBe(false);
		expect(await reasons(made.stub)).toEqual(["queued"]);
		expect(reads).toEqual([]);
	});

	it("leaves a head no run of an agent left, a fork's record and another connection", async () => {
		const made = await workspace();
		await built(made, { repositoryExternalId: undefined });
		await optIn(made);
		expect(await suite(made.stub)).toBe(false);
		await built(made, { number: 13 });
		expect(await suite(made.stub, "900", "nonce-1", NEXT)).toBe(false);
		expect(await suite(made.stub, "900", "nonce-0")).toBe(false);
		expect(await made.stub.listCheckReceipts()).toEqual([]);
	});

	it("takes a pull request two conversations claim for nobody's", async () => {
		const made = await ready();
		await built(made);
		expect(await suite(made.stub)).toBe(false);
	});
});

describe("the fresh read", () => {
	it("ends a suite that passes every test as not enabled, and starts nothing", async () => {
		const made = await ready();
		await suite(made.stub);
		const runs = await runCount(made.stub);
		const { tokens } = provider();
		await alarm(made.stub);
		expect(await reasons(made.stub)).toEqual(["not_enabled"]);
		expect(tokens).toEqual([["100", "7", { checks: "read", pull_requests: "read" }]]);
		expect(await runCount(made.stub)).toBe(runs);
	});

	it.each<[string, GitHubState, string]>([
		["a closed pull request", { pull: { state: "closed" } }, "pull_request"],
		["a missing pull request", { pull: null }, "pull_request"],
		["a head in a fork", { pull: { head: 8 } }, "pull_request"],
		["another base repository", { pull: { base: 8 } }, "pull_request"],
		["another branch", { pull: { ref: "other" } }, "pull_request"],
		["a head that moved", { pull: { sha: NEXT } }, "head_moved"],
		[
			"a check that is green now",
			{ run: { conclusion: "success" } },
			"no_failing_designated_check",
		],
		[
			"a check still running",
			{ run: { status: "in_progress", conclusion: null } },
			"no_failing_designated_check",
		],
		["an undesignated check", { run: { name: "lint" } }, "no_failing_designated_check"],
		["a designated name from the wrong app", { run: { app: 1 } }, "no_failing_designated_check"],
		["a check run of another head", { run: { head: NEXT } }, "no_failing_designated_check"],
		["a permission the App lacks", { status: 422 }, "permission"],
	])("skips %s", async (_, state, reason) => {
		const made = await ready();
		await suite(made.stub);
		provider(state);
		await alarm(made.stub);
		expect(await reasons(made.stub)).toEqual([reason]);
	});

	it.each(["timed_out", "action_required"])("counts %s as failed", async (conclusion) => {
		const made = await ready();
		await suite(made.stub);
		provider({ run: { conclusion } });
		await alarm(made.stub);
		expect(await reasons(made.stub)).toEqual(["not_enabled"]);
	});

	it("tries again when GitHub fails, and gives up after a few times", async () => {
		const made = await ready();
		await suite(made.stub);
		provider({ status: 502 });
		for (let attempt = 1; attempt < 5; attempt++) {
			await alarm(made.stub);
			expect(await reasons(made.stub)).toEqual(["queued"]);
		}
		await alarm(made.stub);
		expect(await reasons(made.stub)).toEqual(["github_unreachable"]);
	});

	it("coalesces suites of one head after the first that counts", async () => {
		const made = await ready();
		await suite(made.stub, "900");
		await suite(made.stub, "901");
		provider();
		await alarm(made.stub);
		expect((await reasons(made.stub)).sort()).toEqual(["coalesced", "not_enabled"]);
	});

	it("does not lose a head to a first suite that does not count", async () => {
		const made = await ready();
		await suite(made.stub, "900");
		provider({ run: { name: "lint" } });
		await alarm(made.stub);
		await suite(made.stub, "901");
		vi.restoreAllMocks();
		provider();
		await alarm(made.stub);
		expect((await reasons(made.stub)).sort()).toEqual([
			"no_failing_designated_check",
			"not_enabled",
		]);
	});

	it.each(["edits", "unverified", undefined] as const)(
		"waits for the owner when the head's oracle review is %s",
		async (oracle) => {
			const made = await workspace();
			await built(made, { oracle });
			await optIn(made);
			await suite(made.stub);
			const { reads } = provider();
			await alarm(made.stub);
			expect(await reasons(made.stub)).toEqual(["waiting_for_owner"]);
			expect(reads).toEqual([]);
		},
	);

	it("asks again what the registry knows after the reads", async () => {
		const made = await ready();
		await suite(made.stub);
		provider({
			during: () =>
				storage?.kv.put("check-evidence-connection:100", { token: "nonce-2", removed: false }),
		});
		await alarm(made.stub);
		expect(await reasons(made.stub)).toEqual(["connection_changed"]);
	});
});
