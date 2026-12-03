import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAgents } from "./agents-worker";

// A server with no email cannot send anyone a reset link, so docs/self-hosting.md tells whoever runs
// it how to make one. This runs what the guide says, against the public routes of the built Worker.

const origin = "https://agents.test";
const PASSWORD = "a-long-test-password";
const NEW_PASSWORD = "another-long-test-password";

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, { settings: { EMAIL_FROM: "" } });
});

afterAll(async () => {
	await agents?.dispose();
});

let clients = 0;

function post(path: string, body: object) {
	clients += 1;
	return agents.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			origin,
			"cf-connecting-ip": `198.51.100.${clients}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
}

const guide = readFileSync(
	join(import.meta.dirname, "..", "..", "..", "docs", "self-hosting.md"),
	"utf8",
);

function fromGuide(pattern: RegExp) {
	const statement = pattern.exec(guide)?.[1];
	if (!statement) throw new Error("The guide has no such statement");
	return statement;
}

const LIST = /"(SELECT id, email FROM user[^"]*)"/;
const MAKE_LINK = /"(INSERT INTO verification [^"]+)"/;

/** Finds someone as the guide says to: by reading the list. */
async function idFromTheList(email: string) {
	const { results } = await agents.db.prepare(fromGuide(LIST)).all();
	const id = (results as { id: string; email: string }[]).find((row) => row.email === email)?.id;
	if (!id) throw new Error("They are not in the list");
	return id;
}

function storedResetIdentifier(token: string) {
	const identifier = `reset-password:${token}`;
	const hash = createHash("sha256").update(identifier).digest("base64url");
	return hash;
}

/** The statement the guide gives, for this person and this token. */
function statementFor(person: string, token: string) {
	const rowId = createHash("sha256").update(`row:${token}`).digest("hex").slice(0, 32);
	const hash = createHash("sha256").update(`reset-password:${token}`).digest("base64url");
	return fromGuide(MAKE_LINK)
		.replaceAll("$ROW_ID", rowId)
		.replaceAll("$HASH", hash)
		.replaceAll("$PERSON", person);
}

async function sessionOf(cookie: string) {
	clients += 1;
	const response = await agents.fetch(`${origin}/api/auth/get-session`, {
		headers: { "cf-connecting-ip": `198.51.100.${clients}`, cookie },
	});
	return response.json();
}

describe("a server that sends no email", () => {
	const migrations = join(import.meta.dirname, "..", "migrations");

	it("ends reset links whose identifiers were plain, and only those", () => {
		const db = new DatabaseSync(":memory:");
		for (const file of readdirSync(migrations)
			.filter((name) => name.endsWith(".sql"))
			.sort()) {
			if (file === "0016_expire-reset-links.sql") {
				db.prepare(
					"INSERT INTO verification (id, identifier, value, expires_at) VALUES ('plain', 'reset-password:plain-token', 'someone', 1)",
				).run();
				db.prepare(
					"INSERT INTO verification (id, identifier, value, expires_at) VALUES ('other', 'sign-up:other-token', 'someone', 1)",
				).run();
			}
			for (const statement of readFileSync(join(migrations, file), "utf8").split(
				"--> statement-breakpoint",
			)) {
				if (statement.trim()) db.exec(statement);
			}
		}
		const left = db
			.prepare("SELECT identifier FROM verification ORDER BY identifier")
			.all()
			.map((row) => ({ ...row }));
		expect(left).toEqual([{ identifier: "sign-up:other-token" }]);
		db.close();
	});

	it("has nobody paste an address into a command", () => {
		// An address can hold a quote or a $( ), and this runs in a shell and in SQL.
		expect(fromGuide(MAKE_LINK)).not.toContain("@");
		expect(fromGuide(LIST)).not.toContain("@");
	});

	it("lets whoever runs it help someone back in, as the guide says, once", async () => {
		const email = "locked-out@reset.test";
		const entered = await post("/sign-up/email", { name: "Ada", email, password: PASSWORD });
		expect(entered.status).toBe(200);
		const cookie = entered.headers
			.getSetCookie()
			.map((line) => line.split(";")[0] ?? "")
			.filter((line) => !line.endsWith("="))
			.join("; ");
		expect(await sessionOf(cookie)).toMatchObject({ user: { email } });

		// It says it cannot do this for them, so the guide is the only way.
		const page = await agents.fetch(`${origin}/forgot-password`);
		expect(await page.text()).toContain("does not send email");

		const token = "a-token-as-openssl-would-make-it";
		await agents.db.prepare(statementFor(await idFromTheList(email), token)).run();
		const legacy = await agents.fetch(
			`${origin}/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent(`${origin}/reset-password`)}`,
			{ redirect: "manual" },
		);
		expect(legacy.status).toBeLessThan(400);
		const legacyLocation = new URL(legacy.headers.get("location") ?? "", origin);
		expect(legacyLocation.pathname).toBe("/reset-password");
		expect(legacyLocation.searchParams.get("token")).toBe(token);
		expect(legacyLocation.searchParams.get("error")).toBeNull();

		const opened = await agents.fetch(`${origin}/reset-password?token=${token}`);
		expect(opened.status).toBe(200);

		const chosen = await post("/reset-password", { token, newPassword: NEW_PASSWORD });
		expect(chosen.status).toBe(200);

		expect(await sessionOf(cookie)).toBeNull();
		expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(401);
		expect((await post("/sign-in/email", { email, password: NEW_PASSWORD })).status).toBe(200);

		const again = await post("/reset-password", {
			token,
			newPassword: "yet-another-long-password",
		});
		expect(again.status).toBe(400);
		expect((await post("/sign-in/email", { email, password: NEW_PASSWORD })).status).toBe(200);
	});

	it("changes nothing with a link for an id nobody has", async () => {
		const token = "a-token-for-nobody";
		await agents.db.prepare(statementFor("not-anyone", token)).run();
		expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(400);
	});

	it("stops taking a link that has run out", async () => {
		const email = "too-late@reset.test";
		const entered = await post("/sign-up/email", { name: "Ada", email, password: PASSWORD });
		expect(entered.status).toBe(200);

		const token = "a-token-left-too-long";
		await agents.db.prepare(statementFor(await idFromTheList(email), token)).run();
		const row = await agents.db
			.prepare("SELECT expires_at AS expiresAt FROM verification WHERE identifier = ?")
			.bind(storedResetIdentifier(token))
			.first<{ expiresAt: number }>();
		// An hour, as the guide says.
		expect(row?.expiresAt).toBeGreaterThan(Date.now() + 59 * 60 * 1000);
		expect(row?.expiresAt).toBeLessThanOrEqual(Date.now() + 60 * 60 * 1000);

		await agents.db
			.prepare("UPDATE verification SET expires_at = ? WHERE identifier = ?")
			.bind(Date.now() - 1000, storedResetIdentifier(token))
			.run();
		expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(400);
		expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
	});
});
