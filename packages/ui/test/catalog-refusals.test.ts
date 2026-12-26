import { expect, it } from "vitest";
import { checkCall } from "../src/catalog";

/**
 * One valid call per component, and every single change to it: a key left out, a key added, and
 * each value swapped for each of the values below, at every depth. All of them were run against the
 * zod schemas this catalog had first (Figures and Choices came later), and the calls listed under
 * each component are the only ones those took. So a change of validator cannot quietly let a call through, or refuse a good one.
 */
const VALID: Record<string, unknown> = {
	Tool: { server: "github", tool: "read_file", status: "ok", meta: "1.2 s" },
	Plan: { title: "Release", steps: [{ label: "Test", status: "running" }] },
	Task: { title: "Read", items: ["a file"] },
	TestResults: { head: "a".repeat(40), checks: [{ name: "test", status: "pass" }] },
	Confirmation: {
		action: "Merge #1",
		digest: "b".repeat(64),
		executor: "track",
		expiresAt: 1,
		state: "pending",
	},
	Message: { from: "user", text: "hi" },
	Figures: { title: "Week", figures: [{ label: "Runs", value: "42", note: "3 failed" }] },
	Choices: { title: "Next", options: ["Show the failed runs"] },
};

const VALUES: Record<string, unknown> = {
	undefined: undefined,
	null: null,
	"empty text": "",
	text: "x",
	"a space": " ",
	markup: "<b>x</b>",
	"120 letters": "x".repeat(120),
	"121 letters": "x".repeat(121),
	"200 letters": "x".repeat(200),
	"201 letters": "x".repeat(201),
	"300 letters": "x".repeat(300),
	"301 letters": "x".repeat(301),
	"20000 letters": "x".repeat(20_000),
	"20001 letters": "x".repeat(20_001),
	"120 emoji": "😀".repeat(120),
	"121 emoji": "😀".repeat(121),
	"40 hex": "0".repeat(40),
	"40 hex and a line": `${"0".repeat(40)}\n`,
	"40 HEX": "A".repeat(40),
	"64 hex": "0".repeat(64),
	zero: 0,
	one: 1,
	minus: -1,
	fraction: 1.5,
	NaN: Number.NaN,
	Infinity: Number.POSITIVE_INFINITY,
	"over the safe range": 2 ** 53,
	true: true,
	"empty list": [],
	"a text in a list": ["x"],
	"50 texts": Array.from({ length: 50 }, () => "x"),
	"51 texts": Array.from({ length: 51 }, () => "x"),
	"30 steps": Array.from({ length: 30 }, () => ({ label: "x", status: "ok" })),
	"31 steps": Array.from({ length: 31 }, () => ({ label: "x", status: "ok" })),
	"50 checks": Array.from({ length: 50 }, () => ({ name: "x", status: "pass" })),
	"51 checks": Array.from({ length: 51 }, () => ({ name: "x", status: "pass" })),
	"empty object": {},
	"an object with a length": { length: 1 },
	...Object.fromEntries(
		["pending", "running", "ok", "error", "refused", "OK"].map((word) => [word, word]),
	),
	...Object.fromEntries(["pass", "fail", "skipped", "approved", "expired"].map((w) => [w, w])),
	user: "user",
	assistant: "assistant",
	system: "system",
};

/** Values at the limits of the two parts that never had a zod schema. */
const LATER: Record<string, unknown> = {
	"8 figures": Array.from({ length: 8 }, () => ({ label: "x", value: "1" })),
	"9 figures": Array.from({ length: 9 }, () => ({ label: "x", value: "1" })),
	"5 texts": Array.from({ length: 5 }, () => "x"),
	"6 texts": Array.from({ length: 6 }, () => "x"),
	"40 letters": "x".repeat(40),
	"41 letters": "x".repeat(41),
	"80 letters": "x".repeat(80),
	"81 letters": "x".repeat(81),
	"a hidden sign": "a\u200bb",
	"a turned text": "a\u202eb",
	"two lines": "a\nb",
};

const EXTRA = ["style", "className", "dangerouslySetInnerHTML", "verified", "children", "toString"];

/** Every changed copy of a value, each with the words for what was changed. */
function* changed(
	value: unknown,
	place: string,
	values: Record<string, unknown>,
): Generator<[string, unknown]> {
	for (const [name, other] of Object.entries(values)) yield [`${place} = ${name}`, other];
	if (Array.isArray(value)) {
		for (const [name, item] of changed(value[0], `${place}[0]`, values)) yield [name, [item]];
	} else if (typeof value === "object" && value !== null) {
		for (const key of EXTRA) yield [`${place} with ${key}`, { ...value, [key]: "x" }];
		yield [
			`${place} with __proto__`,
			JSON.parse(`{"__proto__":{},${JSON.stringify(value).slice(1)}`),
		];
		for (const [key, held] of Object.entries(value)) {
			const { [key]: _, ...rest } = value as Record<string, unknown>;
			yield [`${place} without ${key}`, rest];
			for (const [name, item] of changed(held, `${place}.${key}`, values)) {
				yield [name, { ...value, [key]: item }];
			}
		}
	}
}

const accepted = (component: string) =>
	[
		...changed(
			VALID[component],
			"props",
			["Figures", "Choices"].includes(component) ? { ...VALUES, ...LATER } : VALUES,
		),
	].flatMap(([name, props]) => {
		const checked = checkCall({ component, props });
		if (!checked.ok) return [];
		// What is drawn is what was sent, and a receipt is always marked as unverified.
		const drawn = component === "Confirmation" ? { ...(props as object), verified: false } : props;
		expect(checked.element.props, name).toEqual(drawn);
		return [name];
	});

it.each(Object.keys(VALID))("takes only these changes to a %s", (component) => {
	expect(checkCall({ component, props: VALID[component] }).ok).toBe(true);
	expect(accepted(component)).toMatchSnapshot();
});

it("refuses every other name and every other shape of a call", () => {
	const props = VALID.Message;
	for (const component of [
		"message",
		"Message ",
		"",
		"constructor",
		"Trace",
		1,
		null,
		["Message"],
	]) {
		expect(checkCall({ component, props }).ok, String(component)).toBe(false);
	}
	for (const call of [
		[{ component: "Message", props }],
		{ component: "Message" },
		{ props },
		{ component: "Message", props, key: "x" },
		{ component: "Message", props: JSON.stringify(props) },
		JSON.parse(`{"__proto__":{},"component":"Message","props":${JSON.stringify(props)}}`),
		JSON.stringify({ component: "Message", props }),
	]) {
		expect(checkCall(call).ok, JSON.stringify(call)).toBe(false);
	}
});
