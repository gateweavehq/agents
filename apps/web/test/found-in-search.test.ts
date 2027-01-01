import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAgents } from "./agents-worker";

// What a search engine and a shared link get from the built Worker.

const origin = "https://agents.test";
const staging = "https://agents-staging.test";

let agents: Awaited<ReturnType<typeof startAgents>>;
let copy: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	[agents, copy] = await Promise.all([startAgents(origin), startAgents(staging)]);
});
afterAll(async () => {
	await Promise.all([agents?.dispose(), copy?.dispose()]);
});

const get = (path: string) => agents.fetch(`${origin}${path}`, { redirect: "manual" });
const robots = async (path: string) => (await get(path)).headers.get("x-robots-tag");
const titleOf = async (path: string) =>
	/<title>([^<]*)<\/title>/.exec(await (await get(path)).text())?.[1];

describe("search engines", () => {
	it("are asked to leave out a page with something secret or personal in its address", async () => {
		for (const path of [
			"/reset-password?token=x",
			"/verify-email?token=x",
			"/invite",
			"/invite/x",
			"/forgot-password",
			"/some-workspace",
			"/login?redirect=%2Finvite%2Fx",
		]) {
			expect(await robots(path), path).toBe("noindex");
		}
	});

	it("find the sign-in page, and the start page that leads to it", async () => {
		expect(await robots("/login")).toBeNull();
		expect(await robots("/")).toBeNull();
	});

	it("find nothing of a staging copy", async () => {
		const page = await copy.fetch(`${staging}/login`);
		expect(page.headers.get("x-robots-tag")).toBe("noindex");
	});

	it("are told that a file that is not there is not there, not to sign in", async () => {
		for (const path of ["/robots.txt", "/sitemap.xml"]) {
			expect((await get(path)).status, path).toBe(404);
		}
		// What could be a workspace's name still asks for sign-in.
		expect((await get("/some-workspace")).status).toBe(307);
	});
});

describe("a page's title and shared link", () => {
	it("say which page it is", async () => {
		expect(await titleOf("/login")).toBe("Sign in · Gateweave Agents");
		expect(await titleOf("/reset-password")).toBe("Choose a new password · Gateweave Agents");
		expect(await titleOf("/forgot-password")).toBe("Reset your password · Gateweave Agents");
	});

	it("carry words for a shared link", async () => {
		const html = await (await get("/login")).text();
		for (const name of ["og:title", "og:description", "twitter:card"]) {
			expect(html).toContain(`="${name}"`);
		}
	});
});
