import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";

// SEC-141: limits at public doors, counted where they last.
const origin = "https://agents.test";

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin);
});

afterAll(async () => {
	await agents?.dispose();
});

const register = (clientName: string) =>
	agents.fetch(`${origin}/api/auth/oauth2/register`, {
		method: "POST",
		headers: { "content-type": "application/json", origin, "cf-connecting-ip": "198.51.100.7" },
		body: JSON.stringify({
			client_name: clientName,
			redirect_uris: ["https://client.example/callback"],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});

describe("MCP client registration", () => {
	it("refuses a registration larger than any client sends, and stores nothing of it", async () => {
		const before = await agents.db
			.prepare("SELECT count(*) AS n FROM oauth_client")
			.first<{ n: number }>();
		const answer = await register("x".repeat(20 * 1024));
		expect(answer.status).toBe(413);
		const after = await agents.db
			.prepare("SELECT count(*) AS n FROM oauth_client")
			.first<{ n: number }>();
		expect(after?.n).toBe(before?.n);
	});

	it("drops a client nobody allowed in two days, and keeps a new one", async () => {
		const old = (await (await register("Left unused")).json()) as { client_id: string };
		const fresh = (await (await register("Just registered")).json()) as { client_id: string };
		await agents.db
			.prepare("UPDATE oauth_client SET created_at = ? WHERE client_id = ?")
			.bind(Date.now() - 3 * 24 * 60 * 60 * 1000, old.client_id)
			.run();
		await agents.runScheduled();
		const left = await agents.db
			.prepare("SELECT client_id FROM oauth_client WHERE client_id IN (?, ?)")
			.bind(old.client_id, fresh.client_id)
			.all<{ client_id: string }>();
		expect(left.results.map((row) => row.client_id)).toEqual([fresh.client_id]);
	});
});

describe("workspaces one person owns", () => {
	it("refuses a new one at the limit and keeps every one already there", async () => {
		const owner = await signUp(agents, origin, "many-workspaces");
		const { id: userId } = (await agents.db
			.prepare("SELECT id FROM user WHERE email = ?")
			.bind("many-workspaces@example.com")
			.first<{ id: string }>()) ?? { id: "" };
		const now = Date.now();
		for (let n = 0; n < 20; n++) {
			await agents.db
				.prepare("INSERT INTO organization (id, name, slug, created_at) VALUES (?, ?, ?, ?)")
				.bind(`org_many_${n}`, `Many ${n}`, `many-${n}`, now)
				.run();
			await agents.db
				.prepare(
					"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner,admin', ?)",
				)
				.bind(`mem_many_${n}`, `org_many_${n}`, userId, now)
				.run();
		}
		const refused = await agents.fetch(`${origin}/api/auth/organization/create`, {
			method: "POST",
			headers: owner.headers,
			body: JSON.stringify({ name: "One more", slug: "one-more" }),
		});
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({
			code: "YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS",
		});
		const kept = await agents.db
			.prepare("SELECT count(*) AS n FROM member WHERE user_id = ? AND role LIKE '%owner%'")
			.bind(userId)
			.first<{ n: number }>();
		expect(kept?.n).toBe(20);
	});

	it("still lets a person below the limit make one", async () => {
		const owner = await signUp(agents, origin, "few-workspaces");
		await createWorkspace(agents, origin, owner.headers, "first-of-few");
	});
});
