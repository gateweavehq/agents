import * as v from "valibot";
import { expect, it } from "vitest";
import { webhookPayload } from "../src/webhooks";
import recordings from "./webhook-payload.cases.json";
import { WEBHOOK_PAYLOADS } from "./webhook-payload.corpus";

/** Each object with the order of its keys, which JSON alone would not show for one left undefined. */
const deep = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(deep)
		: typeof value === "object" && value !== null
			? {
					keys: Object.keys(value),
					...Object.fromEntries(Object.entries(value).map(([key, each]) => [key, deep(each)])),
				}
			: value;

// The webhook reads only whether a delivery passed and what was kept, never why one failed.
it("keeps and refuses GitHub's deliveries as zod did", () => {
	const answers = WEBHOOK_PAYLOADS.map((value) => {
		const result = v.safeParse(webhookPayload, value);
		return { kept: result.success ? deep(result.output) : false };
	});
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
