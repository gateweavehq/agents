import { describe, expect, it } from "vitest";
import { checkoutPinned, gitAccess } from "../src/case-checkout";
import { decideOutbound } from "../src/outbound";

const repository = { owner: "acme", name: "site" };
const COMMIT = "c".repeat(40);
const window = { branch: "gateweave/x", from: null, head: COMMIT };
const push = () => new URL("https://github.com/acme/site.git/git-receive-pack");

describe("a case run's sandbox", () => {
	it("gets no write credential, even with a push window open", () => {
		expect(decideOutbound("POST", push(), gitAccess(repository, window, false))).toMatchObject({
			credentials: "write",
		});
		expect(decideOutbound("POST", push(), gitAccess(repository, window, true))).toMatchObject({
			allow: false,
		});
	});

	it("checks out the pinned commit and nothing else", async () => {
		const ran: string[] = [];
		const result = await checkoutPinned(async (args) => {
			ran.push(args.join(" "));
			return { exitCode: 0, output: args[0] === "rev-parse" ? `${COMMIT}\n` : "" };
		}, COMMIT);
		expect(result).toEqual({ ok: true });
		expect(ran).toEqual([
			`fetch --quiet origin ${COMMIT}`,
			`checkout --quiet --detach ${COMMIT}`,
			"rev-parse --verify HEAD",
		]);
	});

	it("says a commit GitHub dropped is gone, and another failure is not", async () => {
		const answer = (output: string) => async () => ({ exitCode: 128, output });
		expect(
			await checkoutPinned(
				answer(`fatal: remote error: upload-pack: not our ref ${COMMIT}`),
				COMMIT,
			),
		).toMatchObject({ gone: true });
		expect(await checkoutPinned(answer("fatal: unable to access"), COMMIT)).not.toHaveProperty(
			"gone",
		);
	});
});
