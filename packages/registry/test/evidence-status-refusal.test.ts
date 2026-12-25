import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RegistryDO } from "../src";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const DAY = 86_400_000;

/** A PKCS#8 key the app client can sign with; GitHub itself is faked. */
async function privateKey(): Promise<string> {
	const pair = (await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const der = new Uint8Array(
		(await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
	);
	const base64 = btoa(String.fromCharCode(...der));
	return `-----BEGIN PRIVATE KEY-----\n${base64.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----\n`;
}
const key = privateKey();

/** GitHub answers every request with this status; returns the paths it was asked for. */
function githubAnswers(status: number) {
	const paths: string[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		paths.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
		return Response.json(
			{
				message:
					status === 422
						? "The permissions requested are not granted to this installation."
						: "Server Error",
			},
			{ status },
		);
	});
	return paths;
}

async function setUp() {
	const stub = env.REGISTRY.getByName(crypto.randomUUID());
	await stub.syncRepositories([
		{
			provider: "github",
			externalId: "7",
			installationId: "100",
			owner: "acme",
			name: "site",
			defaultBranch: "main",
			private: true,
		},
	]);
	const privateKeyPem = await key;
	await runInDurableObject(stub, (instance: RegistryDO) => {
		Object.assign((instance as unknown as { env: Record<string, unknown> }).env, {
			GITHUB_APP_ID: "380",
			GITHUB_APP_PRIVATE_KEY: privateKeyPem,
		});
	});
	return stub;
}

const workKey = (head: string) => `check-evidence-status-work:7:${head}`;

afterEach(() => {
	vi.restoreAllMocks();
});

describe("check evidence status jobs that GitHub refuses (AGT-380)", () => {
	it("ends the job on a 422 and logs it once with GitHub's code, then takes no new jobs", async () => {
		const stub = await setUp();
		const paths = githubAnswers(422);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await stub.publishEvidenceStatus("7", COMMIT_A, 5)).toBe("accepted");
		await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			// A second job of the same installation was already waiting.
			const waiting = state.storage.kv.get<Record<string, unknown>>(workKey(COMMIT_A));
			state.storage.kv.put(workKey(COMMIT_B), {
				...waiting,
				head: COMMIT_B,
				version: crypto.randomUUID(),
			});
			await instance.alarm();
			expect(state.storage.kv.get(workKey(COMMIT_A))).toBeUndefined();
			expect(state.storage.kv.get(workKey(COMMIT_B))).toBeUndefined();
			await instance.alarm();
		});
		expect(paths.every((path) => path === "/app/installations/100/access_tokens")).toBe(true);
		const lines = errors.mock.calls.map((call) => String(call[0]));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("installation 100 (422)");
		expect(lines[0]).toContain("not granted to this installation");
		expect(await stub.publishEvidenceStatus("7", COMMIT_B, 6)).toBe("skipped");
		expect(errors).toHaveBeenCalledTimes(1);
	});

	it("takes jobs again a day after the refusal, and logs a second refusal then", async () => {
		const stub = await setUp();
		githubAnswers(403);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await stub.publishEvidenceStatus("7", COMMIT_A, 5)).toBe("accepted");
		await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			await instance.alarm();
			const refusal = "check-evidence-status-refused:100";
			const recorded = state.storage.kv.get<{ status: number; at: number }>(refusal);
			expect(recorded?.status).toBe(403);
			state.storage.kv.put(refusal, { ...recorded, at: Date.now() - DAY - 1 });
		});
		expect(await stub.publishEvidenceStatus("7", COMMIT_B, 6)).toBe("accepted");
		await runInDurableObject(stub, (instance: RegistryDO) => instance.alarm());
		expect(errors).toHaveBeenCalledTimes(2);
	});

	it("tries again after a 500, and leaves no refusal behind", async () => {
		const stub = await setUp();
		const paths = githubAnswers(500);
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await stub.publishEvidenceStatus("7", COMMIT_A, 5)).toBe("accepted");
		await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			await instance.alarm();
			const work = state.storage.kv.get<{ attempts: number; nextAt: number }>(workKey(COMMIT_A));
			expect(work?.attempts).toBe(1);
			expect(work?.nextAt).toBeGreaterThan(Date.now());
			expect(state.storage.kv.get("check-evidence-status-refused:100")).toBeUndefined();
		});
		expect(paths).toContain("/app/installations/100/access_tokens");
		expect(await stub.publishEvidenceStatus("7", COMMIT_B, 6)).toBe("accepted");
	});

	it("removes a job queued more than a day ago without asking GitHub", async () => {
		const stub = await setUp();
		const paths = githubAnswers(500);
		expect(await stub.publishEvidenceStatus("7", COMMIT_A, 5)).toBe("accepted");
		await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			const work = state.storage.kv.get<Record<string, unknown>>(workKey(COMMIT_A));
			state.storage.kv.put(workKey(COMMIT_A), { ...work, queuedAt: Date.now() - DAY - 1 });
			await instance.alarm();
			expect(state.storage.kv.get(workKey(COMMIT_A))).toBeUndefined();
		});
		expect(paths).toEqual([]);
	});

	it("gives a job queued before this change its day from its next send", async () => {
		const stub = await setUp();
		githubAnswers(500);
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await stub.publishEvidenceStatus("7", COMMIT_A, 5)).toBe("accepted");
		await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			const { queuedAt: _dropped, ...legacy } =
				state.storage.kv.get<Record<string, unknown>>(workKey(COMMIT_A)) ?? {};
			state.storage.kv.put(workKey(COMMIT_A), legacy);
			await instance.alarm();
			const retried = state.storage.kv.get<{ queuedAt?: number }>(workKey(COMMIT_A));
			expect(retried?.queuedAt).toBeGreaterThan(Date.now() - 60_000);
		});
	});
});
