import { APICallError } from "ai";
import { describe, expect, it } from "vitest";
import { describeFailure } from "../src/models";

const failure = (statusCode: number, body: object) =>
	new APICallError({
		message: "provider words",
		url: "https://provider.example",
		requestBodyValues: {},
		statusCode,
		responseBody: JSON.stringify(body),
	});
const said = (statusCode: number, body: object = {}) =>
	describeFailure({ provider: "openai", model: "m" }, failure(statusCode, body));

describe("an account without credit", () => {
	it.each([
		[402, {}],
		[429, { error: { type: "insufficient_quota", code: "insufficient_quota" } }],
		[400, { error: { message: "Your credit balance is too low to access the API." } }],
	])("is named as such for %i", (status, body) => {
		expect(said(status, body)).toContain("out of credit");
		expect(said(status, body)).not.toContain("Try again");
	});

	it("leaves an ordinary limit and an ordinary refusal their sentences", () => {
		expect(said(429, { error: { type: "rate_limit_error" } })).toContain("Try again shortly");
		expect(said(400, { error: { message: "Bad request" } })).not.toContain("credit");
	});
});
