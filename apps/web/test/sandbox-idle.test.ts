import { expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { callServerFn, decodeServerFn } from "./server-fn";

const origin = "https://agents.test";

async function idleMinutesOf(settings: Record<string, string>) {
	const agents = await startAgents(origin, settings ? { settings } : undefined);
	try {
		const owner = await signUp(agents, origin, "idle-owner");
		const slug = `idle-${crypto.randomUUID().slice(0, 8)}`;
		await createWorkspace(agents, origin, owner.headers, slug);
		const res = await callServerFn(agents, origin, "getProviderKeys", {
			data: slug,
			cookie: owner.headers.cookie,
			client: owner.headers["cf-connecting-ip"],
			method: "GET",
		});
		expect(res.failed, res.text).toBe(false);
		return (decodeServerFn(JSON.parse(res.text)) as { result: { sandboxIdleMinutes: number } })
			.result.sandboxIdleMinutes;
	} finally {
		await agents.dispose();
	}
}

it("tells the page the default five minutes when the deployment sets none", async () => {
	expect(await idleMinutesOf({})).toBe(5);
});

it("tells the page the deployment's setting", async () => {
	expect(await idleMinutesOf({ SANDBOX_IDLE_MINUTES: "12" })).toBe(12);
});
