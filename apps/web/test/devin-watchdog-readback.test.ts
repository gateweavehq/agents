import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";

// The staging-only watchdog readback: an admin gets redacted lane state; everybody and
// everywhere else gets the same 404.

const origin = "https://agents-staging.gateweave.com";
const sessionOne = `devin-${"a".repeat(32)}`;
const sessionTwo = `devin-${"b".repeat(32)}`;
const token = "cog_fixture_token";

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, {
		hosts: {
			"api.devin.ai": (request) => {
				const url = request.url;
				if (url.includes("/messages")) {
					return Response.json({
						items: [
							{
								event_id: "evt-web-readback",
								source: "devin",
								message: "ordinary progress",
								created_at: 1_700_000_000,
							},
						],
						end_cursor: null,
						has_next_page: false,
					});
				}
				if (url.includes("devin-a")) {
					return Response.json({ status: "running", status_detail: "working" });
				}
				return Response.json({ status: "running", status_detail: "waiting_for_user" });
			},
		},
	});
});

afterAll(async () => {
	await agents?.dispose();
});

async function addMember(workspaceId: string, userId: string, role = "member") {
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, userId, role, Date.now())
		.run();
}

describe("the staging Devin watchdog readback", () => {
	it("is admin-only, staging-only and redacted", async () => {
		const owner = await signUp(agents, origin, "watchdog-owner");
		const stranger = await signUp(agents, origin, "watchdog-stranger");
		const plain = await signUp(agents, origin, "watchdog-member");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "watchdog-proof");
		await createWorkspace(agents, origin, owner.headers, "unconfigured-watchdog");
		await addMember(workspaceId, plain.userId);

		const path = `${origin}/api/devin-watchdog/watchdog-proof`;
		const unconfigured = await agents.fetch(`${origin}/api/devin-watchdog/unconfigured-watchdog`, {
			headers: owner.headers,
		});
		expect(unconfigured.status).toBe(404);

		const watchdog = JSON.stringify({
			workspaceId,
			orgId: "org-fixture123456",
			sessions: [
				{ bindingId: "worker-one", sessionId: sessionOne },
				{ bindingId: "worker-two", sessionId: sessionTwo },
			],
		});
		await agents.restartWith({ AGENTS_DEVIN_WATCHDOG: watchdog });
		const credentialFree = await agents.fetch(path, { headers: owner.headers });
		expect(credentialFree.status).toBe(200);
		const disabled = (await credentialFree.json()) as { lanes: Record<string, unknown>[] };
		expect(disabled.lanes).toEqual([
			{
				alias: "worker-one",
				state: "pending",
				lastPollAt: null,
				lastOutcome: "disabled",
				nextPollAt: null,
			},
			{
				alias: "worker-two",
				state: "pending",
				lastPollAt: null,
				lastOutcome: "disabled",
				nextPollAt: null,
			},
		]);

		await agents.restartWith({
			AGENTS_DEVIN_WATCHDOG: watchdog,
			AGENTS_DEVIN_WATCHDOG_TOKEN: token,
		});

		const response = await agents.fetch(path, { headers: owner.headers });
		expect(response.status, await response.clone().text()).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const body = (await response.json()) as { lanes: Record<string, unknown>[] };
		expect(body.lanes.map((lane) => lane.alias)).toEqual(["worker-one", "worker-two"]);
		expect(body.lanes).toHaveLength(2);
		for (const lane of body.lanes) {
			expect(Object.keys(lane).sort()).toEqual([
				"alias",
				"lastOutcome",
				"lastPollAt",
				"nextPollAt",
				"state",
			]);
			expect([
				"pending",
				"working",
				"blocked",
				"waiting_no_ready",
				"waiting",
				"terminal",
				"unknown",
				"unavailable",
			]).toContain(lane.state);
			expect(["pending", "observed", "degraded", "retry_scheduled", "disabled"]).toContain(
				lane.lastOutcome,
			);
		}

		const serialized = JSON.stringify(body);
		expect(serialized).not.toContain(sessionOne);
		expect(serialized).not.toContain(sessionTwo);
		expect(serialized).not.toContain(token);
		expect(serialized).not.toContain("org-fixture123456");
		expect(serialized).not.toContain("evt-web-readback");
		expect(serialized).not.toContain("ordinary progress");
		expect(serialized).not.toContain("end_cursor");

		for (const person of [stranger, plain]) {
			const denied = await agents.fetch(path, { headers: person.headers });
			expect(denied.status).toBe(404);
		}
		const productionOrigin = await agents.fetch(
			"https://agents.gateweave.com/api/devin-watchdog/watchdog-proof",
			{ headers: owner.headers },
		);
		expect(productionOrigin.status).toBe(404);
	});
});
