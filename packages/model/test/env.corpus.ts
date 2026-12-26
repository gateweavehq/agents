/**
 * What owners and admins type into an environment set and a secret. What zod's envName,
 * envSetContent, envSetInput, envSetEditInput and envSecretInput made of each (their problems, or
 * the value kept) was recorded on the parent of the commit that added this file (AGT-391) in
 * env.cases.json, in this order. The web forms that hold one reuse these.
 */
const EMOJI = "\u{1F600}";
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const own = (): unknown[] => [null, undefined, true, 5, "5", [], {}, Number.NaN];

export const ENV_NAMES: readonly unknown[] = [
	"API_TOKEN",
	"_PRIVATE",
	"A",
	"A1_B2",
	"api_token",
	"Api_Token",
	"1TOKEN",
	"API-TOKEN",
	"API TOKEN",
	" API_TOKEN",
	"API_TOKEN\n",
	"ÇAY",
	"A".repeat(100),
	"A".repeat(101),
	"a".repeat(101),
	"",
	...OTHER,
];

export const ENV_VALUES: readonly unknown[] = [
	"",
	"1",
	"  spaced  ",
	"line one\nline two",
	"x".repeat(10_000),
	"x".repeat(10_001),
	EMOJI.repeat(5000),
	EMOJI.repeat(5001),
	...OTHER,
];

/** `count` variables named V0, V1, … */
const many = (count: number, prefix = "V"): Record<string, string> =>
	Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${i}`, "1"]));
const names = (count: number, prefix = "S"): string[] =>
	Array.from({ length: count }, (_, i) => `${prefix}${i}`);

export const VARIABLES: readonly unknown[] = [
	{},
	{ API_URL: "https://example.com", MODE: "test" },
	many(200),
	many(201),
	{ api_url: "x" },
	{ "1A": "x", B: 5 },
	{ GOOD: "x", "BAD NAME": "y", ALSO_BAD: "z".repeat(10_001) },
	{ [`${"A".repeat(101)}`]: "x" },
	{ "": "x" },
	{ A: null },
	...own(),
];

export const SECRETS: readonly unknown[] = [
	[],
	["API_TOKEN"],
	["API_TOKEN", "API_TOKEN"],
	["MODE"],
	["lower", "1BAD", 5],
	names(200),
	names(201),
	"API_TOKEN",
	...own(),
];

export const SET_NAMES: readonly unknown[] = [
	"Staging",
	"  Staging  ",
	"",
	"   ",
	"a".repeat(200),
	"a".repeat(201),
	` ${"a".repeat(200)} `,
	EMOJI.repeat(200),
	EMOJI.repeat(201),
	...OTHER,
];

export const ASSET_IDS: readonly unknown[] = ["a-1", "", "a".repeat(64), "a".repeat(65), ...OTHER];

export const SECRET_VALUES: readonly unknown[] = [
	"s3cret",
	"s3cret\n",
	"s3cret\r\n",
	"s3cret\n\n",
	"s3cret\r",
	"\n",
	"\r\n",
	"",
	" ",
	"  s3cret  ",
	"x".repeat(10_000),
	`${"x".repeat(10_000)}\n`,
	"x".repeat(10_001),
	EMOJI.repeat(5000),
	EMOJI.repeat(5001),
	...OTHER,
];

export type EnvSchema = "name" | "content" | "set" | "setEdit" | "secret";
export type EnvCase = { schema: EnvSchema; value: unknown };

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
export function envCases(): EnvCase[] {
	const out: EnvCase[] = [];
	const content = () => ({ variables: { API_URL: "https://example.com" }, secrets: ["API_TOKEN"] });
	const shapes: [EnvSchema, () => Record<string, unknown>, Record<string, readonly unknown[]>][] = [
		["content", content, {}],
		["set", () => ({ ...content(), name: "Staging" }), { name: SET_NAMES }],
		["setEdit", () => ({ ...content(), assetId: "a-1" }), { assetId: ASSET_IDS }],
		[
			"secret",
			() => ({ assetId: "a-1", name: "API_TOKEN", value: "s3cret" }),
			{ assetId: ASSET_IDS, name: ENV_NAMES, value: SECRET_VALUES },
		],
	];
	for (const name of ENV_NAMES) out.push({ schema: "name", value: name });
	for (const [schema, base, pools] of shapes) {
		out.push({ schema, value: base() });
		const all: Record<string, readonly unknown[]> =
			schema === "secret"
				? pools
				: {
						variables: VARIABLES,
						secrets: SECRETS,
						...pools,
						"variables.value": ENV_VALUES,
					};
		for (const [path, pool] of Object.entries(all)) {
			for (const item of pool) {
				const value = base();
				if (path === "variables.value") value.variables = { API_URL: item };
				else value[path] = item;
				out.push({ schema, value });
			}
			if (path !== "variables.value") {
				const value = base();
				delete value[path];
				out.push({ schema, value });
			}
		}
		out.push({ schema, value: { ...base(), extra: "kept out" } });
		for (const whole of own()) out.push({ schema, value: whole });
	}
	// The limits and the duplicate check, with other problems at the same time.
	const mixed: [EnvSchema, unknown][] = [
		["content", { variables: many(150), secrets: names(50) }],
		["content", { variables: many(150), secrets: names(51) }],
		["content", { variables: { MODE: "x", API: "y" }, secrets: ["API", "MODE", "API"] }],
		["content", { variables: many(201), secrets: ["V0"] }],
		["content", { variables: { bad: "x" }, secrets: ["bad"] }],
		["content", { variables: { A: "x".repeat(10_001) }, secrets: ["A"] }],
		["set", { variables: many(150), secrets: names(51), name: "" }],
		["set", { variables: { A: "1" }, secrets: ["A"], name: 5 }],
		["set", { variables: 5, secrets: ["A"], name: "" }],
		["setEdit", { variables: { A: "1" }, secrets: ["A", "A"], assetId: "" }],
		["setEdit", { secrets: [], assetId: "a".repeat(65) }],
		["secret", { assetId: "", name: "lower", value: "" }],
		["secret", { assetId: 5, name: 5, value: 5 }],
	];
	for (const [schema, value] of mixed) out.push({ schema, value });
	return out;
}
