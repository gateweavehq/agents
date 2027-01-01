import { describe, expect, it } from "vitest";
import { boundedRegistration, MAX_REGISTRATION_BYTES } from "./registration-size";

const register = (body: string, headers: Record<string, string> = {}) =>
	new Request("https://agents.example/api/auth/oauth2/register", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body,
	});

describe("a client registration's size", () => {
	it("passes a real registration through with its body intact", async () => {
		const body = JSON.stringify({
			client_name: "Editor",
			redirect_uris: ["https://editor.example/cb"],
		});
		const passed = await boundedRegistration(register(body));
		expect(passed).toBeInstanceOf(Request);
		expect(await (passed as Request).text()).toBe(body);
	});

	it("refuses one over the limit before anything reads it as a registration", async () => {
		const answer = await boundedRegistration(
			register(JSON.stringify({ client_name: "x".repeat(MAX_REGISTRATION_BYTES) })),
		);
		expect(answer).toBeInstanceOf(Response);
		expect((answer as Response).status).toBe(413);
		expect(await (answer as Response).json()).toMatchObject({ error: "invalid_client_metadata" });
	});

	it("counts the bytes read, not the length the sender declares", async () => {
		const body = "x".repeat(MAX_REGISTRATION_BYTES + 1);
		const stream = new Request("https://agents.example/", { method: "POST", body }).body;
		const request = new Request("https://agents.example/api/auth/oauth2/register/", {
			method: "POST",
			body: stream,
			// @ts-expect-error Node needs this for a streamed body.
			duplex: "half",
		});
		expect(((await boundedRegistration(request)) as Response).status).toBe(413);
	});

	it("leaves every other auth request alone", async () => {
		const other = new Request("https://agents.example/api/auth/sign-in/email", {
			method: "POST",
			body: "x".repeat(MAX_REGISTRATION_BYTES * 2),
		});
		expect(await boundedRegistration(other)).toBe(other);
	});
});
