import { createHash, randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "./fixtures";
import { createWorkspace, signUp, unique, waitForHydration } from "./helpers";

// The external consent pages in a real browser: choosing a workspace and allowing access both
// carry the exact signed OAuth query, even when the address bar also carries unsigned analytics.

function openStateDb() {
	const directory = resolve(
		import.meta.dirname,
		"../.wrangler/e2e-state/v3/d1/miniflare-D1DatabaseObject",
	);
	const file = readdirSync(directory).find((name) => name.endsWith(".sqlite"));
	if (!file) throw new Error("No local D1 database found");
	return new DatabaseSync(join(directory, file));
}

function pkce() {
	const verifier = randomBytes(32).toString("base64url");
	return {
		verifier,
		challenge: createHash("sha256").update(verifier).digest("base64url"),
	};
}

test("external consent pages act on the signed query, not unsigned address-bar parameters", async ({
	page,
}) => {
	const person = await signUp(page);
	const signed = await createWorkspace(page);
	await page.goto("/");
	await waitForHydration(page);
	const active = await createWorkspace(page);
	const origin = new URL(page.url()).origin;
	const clientId = unique("external-client");
	const redirectUri = "http://127.0.0.1:47199/callback";
	const now = Date.now();
	let userId = "";
	let signedWorkspaceId = "";
	let activeWorkspaceId = "";
	const db = openStateDb();
	try {
		db.prepare(
			"INSERT INTO oauth_client(id,client_id,redirect_uris,name,token_endpoint_auth_method,scopes,grant_types,response_types,require_pkce,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
		).run(
			`row-${clientId}`,
			clientId,
			JSON.stringify([redirectUri]),
			"External browser test",
			"none",
			JSON.stringify(["openid", "agents:external-read"]),
			JSON.stringify(["authorization_code", "refresh_token"]),
			JSON.stringify(["code"]),
			1,
			now,
			now,
		);
		db.prepare(
			"INSERT INTO oauth_client_resource(id,client_id,resource_id,created_at) VALUES(?,?,?,?)",
		).run(`resource-${clientId}`, clientId, `${origin}/mcp/external`, now);
		const user = db.prepare("SELECT id FROM user WHERE email = ?").get(person.email) as {
			id: string;
		};
		userId = user.id;
		const signedOrganization = db
			.prepare("SELECT id FROM organization WHERE slug = ?")
			.get(signed.slug) as { id: string };
		signedWorkspaceId = signedOrganization.id;
		const organization = db
			.prepare("SELECT id FROM organization WHERE slug = ?")
			.get(active.slug) as { id: string };
		activeWorkspaceId = organization.id;
		db.prepare("UPDATE session SET active_organization_id = ? WHERE user_id = ?").run(
			organization.id,
			user.id,
		);
	} finally {
		db.close();
	}

	const { challenge } = pkce();
	const authorize = new URL(`${origin}/api/auth/oauth2/authorize`);
	authorize.searchParams.set("response_type", "code");
	authorize.searchParams.set("client_id", clientId);
	authorize.searchParams.set("redirect_uri", redirectUri);
	authorize.searchParams.set("scope", "openid agents:external-read");
	authorize.searchParams.set("resource", `${origin}/mcp/external`);
	authorize.searchParams.set("state", randomBytes(8).toString("hex"));
	authorize.searchParams.set("code_challenge", challenge);
	authorize.searchParams.set("code_challenge_method", "S256");

	const chooserPosts: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("/api/auth/oauth2/choose-external-workspace")) {
			chooserPosts.push(request.postData() ?? "");
		}
	});
	await page.goto(authorize.toString());
	await expect(page).toHaveURL(/\/oauth\/workspace\?/);
	await expect(page.getByRole("heading", { name: "Choose a workspace" })).toBeVisible();
	await page.evaluate(() => {
		window.history.replaceState(null, "", `${window.location.href}&utm_source=share`);
	});
	await page.getByRole("button", { name: signed.name }).click();

	await expect(page).toHaveURL(/\/oauth\/consent\?/);
	expect(chooserPosts).toHaveLength(1);
	const chooserBody = JSON.parse(chooserPosts[0] ?? "{}") as { oauth_query?: string };
	expect(chooserBody.oauth_query).toBeTruthy();
	expect(chooserBody.oauth_query).not.toContain("utm_source");
	await expect(page.getByText(signed.name, { exact: true })).toBeVisible();
	await expect(page.getByText(active.name, { exact: true })).toBeHidden();

	await page.evaluate(() => {
		window.history.replaceState(null, "", `${window.location.href}&utm_source=share`);
	});
	await page.reload();
	await waitForHydration(page);
	await expect(page.getByText(signed.name, { exact: true })).toBeVisible();
	const consentRequest = page.waitForRequest((request) =>
		request.url().includes("/api/auth/oauth2/consent"),
	);
	await page.getByRole("button", { name: "Allow" }).click();
	const request = await consentRequest;
	const consentBody = JSON.parse(request.postData() ?? "{}") as { oauth_query?: string };
	expect(consentBody.oauth_query).toBeTruthy();
	expect(consentBody.oauth_query).not.toContain("utm_source");
	expect((await request.response())?.ok()).toBe(true);

	const after = openStateDb();
	try {
		const consent = after
			.prepare("SELECT reference_id FROM oauth_consent WHERE client_id = ? AND user_id = ?")
			.get(clientId, userId) as { reference_id?: string } | undefined;
		expect(consent?.reference_id).toBe(signedWorkspaceId);
		const session = after
			.prepare("SELECT active_organization_id FROM session WHERE user_id = ?")
			.get(userId) as { active_organization_id?: string } | undefined;
		expect(session?.active_organization_id).toBe(activeWorkspaceId);
	} finally {
		after.close();
	}
});
