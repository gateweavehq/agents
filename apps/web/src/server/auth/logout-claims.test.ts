import { zodParse } from "@gateweave/agents-model/schema";
import { describe, expect, it } from "vitest";
import { zodShapedValidator } from "#/lib/validator";
import recorded from "./logout-claims.cases.json" with { type: "json" };
import { LOGOUT_BODIES, LOGOUT_CLAIMS } from "./logout-claims.corpus";
import { logoutReaders } from "./oidc-sign-in";

/** The value with each object's keys named, in order, and left-out values marked. */
const deep = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(deep)
		: value && typeof value === "object"
			? {
					keys: Object.keys(value),
					...Object.fromEntries(Object.entries(value).map(([k, x]) => [k, deep(x)])),
				}
			: value === undefined
				? "(undefined)"
				: value;

describe("the back-channel logout", () => {
	it("keeps the claims zod kept, and throws what zod threw for the rest", () => {
		const got = LOGOUT_CLAIMS.map((value) => {
			try {
				return { kept: deep(zodParse(logoutReaders.claims, value)) };
			} catch (error) {
				return { thrown: { name: (error as Error).name, message: (error as Error).message } };
			}
		});
		expect(got).toEqual(recorded.claims);
	});

	it("sends better-call the body zod sent, or zod's problems", async () => {
		const validator = zodShapedValidator(logoutReaders.body)["~standard"];
		const got = await Promise.all(
			LOGOUT_BODIES.map(async (value) => {
				const r = await validator.validate(value);
				return "issues" in r && r.issues
					? { issues: JSON.parse(JSON.stringify(r.issues)) }
					: { kept: deep((r as { value: unknown }).value) };
			}),
		);
		expect(got).toEqual(recorded.bodies);
	});
});
