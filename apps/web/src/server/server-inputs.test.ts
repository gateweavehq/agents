import { zodParse } from "@gateweave/agents-model/schema";
import { describe, expect, it, vi } from "vitest";
import { zodShapedValidator } from "#/lib/validator";
import { deleteAccountBody } from "./auth/delete-account";
import { parseSender } from "./email/mailer";
import recorded from "./server-inputs.cases.json" with { type: "json" };
import { CURSORS, DELETE_BODIES, SENDERS } from "./server-inputs.corpus";

vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {}, env: {} }));
vi.mock("./auth", () => ({ db: {} }));
vi.mock("./registry", () => ({}));
const { backupCursor } = await import("./backup");

const thrown = (run: () => unknown) => {
	try {
		return { kept: run() };
	} catch (error) {
		return { thrown: { name: (error as Error).name, message: (error as Error).message } };
	}
};

describe("what the server reads as zod read it", () => {
	it("takes the senders zod took, and names them the same way", () => {
		expect(SENDERS.map((s) => ({ kept: parseSender(s) ?? false }))).toEqual(recorded.senders);
	});

	it("takes the backup cursors zod took, and refuses the rest with zod's message", () => {
		const got = CURSORS.map((c) => thrown(() => zodParse(backupCursor, c)));
		expect(got).toEqual(recorded.cursors);
	});

	it("sends better-call the deletion body zod sent, or zod's problems", async () => {
		const validator = zodShapedValidator(deleteAccountBody)["~standard"];
		const got = await Promise.all(
			DELETE_BODIES.map(async (b) => {
				const r = await validator.validate(b);
				return "issues" in r && r.issues
					? { issues: JSON.parse(JSON.stringify(r.issues)) }
					: { kept: JSON.parse(JSON.stringify((r as { value: unknown }).value)) };
			}),
		);
		expect(got).toEqual(recorded.deleteBodies);
	});
});
