import { describe, expect, it, vi } from "vitest";
import { zodShapedValidator } from "#/lib/validator";
import type { Mailer } from "../email/mailer";
import { tellOfChangedPassword, validName, validRename } from "./account-changes";
import recorded from "./account-inputs.cases.json" with { type: "json" };
import { NAME_VALUES, PASSWORD_ANSWERS, RENAMES, WORKSPACE_CHOICES } from "./account-inputs.corpus";
import { externalWorkspaceChoice } from "./external-consent";

const kept = (read: () => unknown) => {
	try {
		return { kept: JSON.parse(JSON.stringify(read())) };
	} catch (error) {
		expect((error as { body?: { code?: string } }).body?.code).toBe("INVALID_NAME");
		return { kept: false };
	}
};

describe("what the account page and the external consent send, read as zod read it", () => {
	it("keeps the names zod kept, trimmed the same way", () => {
		expect(NAME_VALUES.map((value) => kept(() => validName(value)))).toEqual(recorded.names);
	});

	it("keeps the renames zod kept, and nothing else", () => {
		expect(RENAMES.map((value) => kept(() => validRename(value)))).toEqual(recorded.renames);
	});

	it("emails about a changed password exactly when zod read an address", async () => {
		const got = [];
		for (const value of PASSWORD_ANSWERS) {
			const send = vi.fn(async () => {});
			await tellOfChangedPassword(value, { send } as unknown as Mailer);
			got.push({
				kept: send.mock.calls.length
					? (send.mock.calls[0] as unknown as [{ to: string }])[0].to
					: false,
			});
		}
		expect(got).toEqual(recorded.passwordAnswers);
	});

	it("sends better-call the workspace choice zod sent, or zod's problems", async () => {
		const validator = zodShapedValidator(externalWorkspaceChoice)["~standard"];
		const got = await Promise.all(
			WORKSPACE_CHOICES.map(async (value) => {
				const r = await validator.validate(value);
				return "issues" in r && r.issues
					? { issues: JSON.parse(JSON.stringify(r.issues)) }
					: { kept: JSON.parse(JSON.stringify((r as { value: unknown }).value)) };
			}),
		);
		expect(got).toEqual(recorded.workspaceChoices);
	});
});
