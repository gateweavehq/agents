/**
 * Values the registry's Durable Object might read as its objects. What zod made of each (its
 * problems, or the value kept) was recorded on the parent of the commit that added this file
 * (AGT-391) in registry-do-checks.cases.json, in this order. A kept text over 4,096 characters
 * and a kept Uint8Array are recorded as their length and SHA-256.
 */
import { OUTSIDE_TASK_TEXT_MAX, TRIGGER_LIMITS } from "@gateweave/agents-model";

const OTHER: readonly unknown[] = [null, undefined, true, false, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
const EMOJI = "\u{1F600}";
const around = (n: number) => [text(n - 1), text(n), text(n + 1)];
const texts = (least: 0 | 1, most: number) => [
	...(least === 0 ? [] : [""]),
	" ",
	...around(most),
	`${text(most - 1)}${EMOJI}`,
	...OTHER,
];
const MOMENTS: readonly unknown[] = [
	0,
	1,
	-1,
	1.5,
	-0,
	2 ** 53,
	Number.MAX_SAFE_INTEGER,
	Number.POSITIVE_INFINITY,
	"1",
	...OTHER,
];
const NAMES: readonly unknown[] = ["", " ", "a", "acme/app", ...OTHER];
const UUIDS: readonly unknown[] = [
	"0c8b9f1e-3a5d-4c2b-9e7f-1a2b3c4d5e6f",
	"0C8B9F1E-3A5D-4C2B-9E7F-1A2B3C4D5E6F",
	"0c8b9f1e-3a5d-0c2b-9e7f-1a2b3c4d5e6f",
	"0c8b9f1e3a5d4c2b9e7f1a2b3c4d5e6f",
	"",
	...OTHER,
];

/** The good value, each pool item in it, each key left out, a key not named, then other values. */
function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	for (const key of Object.keys(good)) {
		const { [key]: _, ...rest } = good;
		out.push(rest);
	}
	out.push({ ...good, extra: 1 }, ...OTHER, "x", [good]);
	return out;
}

const retention = { repository: "acme/app", number: 7, expiresAt: 1_700_000_000_000 };
const lifecycle = {
	repository: "acme/app",
	number: 7,
	state: "open",
	observedAt: 1_700_000_000_000,
};
const observation = { repository: "acme/app", number: 7, version: 1 };
const reconciliation = {
	installationId: "12",
	externalId: "34",
	number: 7,
	attempts: 0,
	nextAt: 1_700_000_000_000,
	version: "0c8b9f1e-3a5d-4c2b-9e7f-1a2b3c4d5e6f",
};
const headers = { id: "delivery-1", timestamp: "1700000000", signature: "sha256=ab" };
const bodies = TRIGGER_LIMITS.bodyBytes;

export const OBJECTS = {
	evidenceRetention: cases(
		{ ...retention, sweptAt: 1_700_000_000_001 },
		{ repository: NAMES, number: MOMENTS, expiresAt: MOMENTS, sweptAt: MOMENTS },
	),
	pullRequestLifecycle: cases(
		{ ...lifecycle, observationVersion: 2 },
		{
			repository: NAMES,
			number: MOMENTS,
			state: ["open", "merged", "closed", "Open", "draft", ...OTHER],
			observedAt: MOMENTS,
			observationVersion: MOMENTS,
		},
	),
	pullRequestObservation: cases(
		{ ...observation, installationId: "12", externalId: "34", connection: "c", lifetime: "" },
		{
			repository: NAMES,
			number: MOMENTS,
			version: MOMENTS,
			installationId: NAMES,
			externalId: NAMES,
			connection: NAMES,
			lifetime: NAMES,
		},
	),
	pullRequestReconciliation: cases(
		{
			...reconciliation,
			connection: "c",
			lifetime: "",
			observationVersion: 3,
			suspendedAt: 1_700_000_000_002,
		},
		{
			installationId: NAMES,
			externalId: NAMES,
			number: MOMENTS,
			attempts: MOMENTS,
			nextAt: MOMENTS,
			version: UUIDS,
			connection: NAMES,
			lifetime: NAMES,
			observationVersion: MOMENTS,
			suspendedAt: MOMENTS,
		},
	),
	triggerHeaders: cases(headers, {
		id: [...texts(1, 256), "a b", "a\tb", "é", "~!", "\u007f"],
		timestamp: texts(1, 20),
		signature: texts(1, 2000),
	}),
	triggerDelivery: cases(
		{ triggerId: "t1", headers, body: "{}" },
		{
			triggerId: texts(1, 64),
			headers: [headers, { ...headers, id: "" }, { id: "a" }, ...OTHER],
			body: [
				"",
				text(bodies),
				text(bodies + 1),
				new Uint8Array(0),
				new Uint8Array([1, 2, 3]),
				new Uint8Array(bodies),
				new Uint8Array(bodies + 1),
				new Uint16Array(2),
				{ byteLength: 5 },
				{ byteLength: bodies + 1 },
				5,
				true,
				[],
				{},
				null,
				undefined,
			],
		},
	),
	outsideTask: cases(
		{ agent: "reviewer", requestId: "r1", askedBy: "p1", askedVia: "slack", task: "Look" },
		{
			agent: texts(1, 200),
			requestId: texts(1, 64),
			askedBy: texts(1, 64),
			askedVia: texts(0, 200),
			task: texts(1, OUTSIDE_TASK_TEXT_MAX),
		},
	),
} satisfies Record<string, unknown[]>;

export type ObjectName = keyof typeof OBJECTS;

/** A kept value as the recordings write it: long texts and byte arrays as their length and digest. */
export function recorded(value: unknown, digest: (text: string) => string): unknown {
	if (typeof value === "string" && value.length > 4096) {
		return { textOf: value.length, sha256: digest(value) };
	}
	if (value instanceof Uint8Array) {
		return { bytes: value.length, sha256: digest(Array.from(value).join(",")) };
	}
	if (Array.isArray(value)) return value.map((item) => recorded(item, digest));
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, recorded(item, digest)]),
		);
	}
	return value;
}
