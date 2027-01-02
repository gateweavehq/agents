import type { FlowStep } from "@gateweave/agents-model";
import { expect, it } from "vitest";
import { approvalAction, renderRequest } from "./render";

const send: Extract<FlowStep, { kind: "http" }> = {
	id: "send",
	kind: "http",
	method: "POST",
	url: "https://example.com/{{input.title}}",
	headers: [{ name: "X-Title", value: "{{input.title}}" }],
	body: '{"text": "{{input.title}}", "later": "{{steps.late.text}}"}',
	timeoutSeconds: 30,
};
const ask: FlowStep = {
	id: "ask",
	kind: "approval",
	message: "Send {{input.title}}?",
	approver: "admin",
	expiresSeconds: 60,
};

it("asks about a request exactly as it will be sent, with what is not known yet left open", () => {
	const context = { input: { title: 'A "new"\nrelease' }, steps: {} };
	const action = JSON.parse(approvalAction([ask, send], 0, context));
	const sent = renderRequest(send, context);
	expect(action.message).toBe('Send A "new"\nrelease?');
	expect(action.then[0]).toMatchObject({ url: sent.url, headers: sent.headers });
	expect(action.then[0].url).toBe("https://example.com/A%20%22new%22%0Arelease");
	expect(action.then[0].body).toBe(
		'{"text": "A \\"new\\"\\nrelease", "later": "{{steps.late.text}}"}',
	);
});
