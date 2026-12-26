/**
 * Values the registry might be handed as a row's id. What zod's `registryId` (inputs.ts,
 * `z.string().min(1).max(64)`) and `registryId.optional()` made of each (the value, or the
 * message of the ZodError .parse threw) was recorded at 9e2eb90 (AGT-391) in
 * registry-id.cases.json, in this order.
 */
const EMOJI = "\u{1F600}";

export const REGISTRY_ID_VALUES: readonly unknown[] = [
	"r-1",
	"0f6d897e-1b2c-4d5e-8f90-123456789abc",
	"",
	" ",
	"x".repeat(63),
	"x".repeat(64),
	"x".repeat(65),
	EMOJI.repeat(64),
	EMOJI.repeat(65),
	"\uD800".repeat(65),
	"x".repeat(5000),
	null,
	undefined,
	true,
	5,
	Number.NaN,
	[],
	["r-1"],
	{},
	{ length: 0 },
	{ length: 65 },
];

/** Lists of ids, as `z.array(registryId).max(1000)` read them in projects and scans. */
export const REGISTRY_ID_LISTS: readonly unknown[] = [
	[],
	["r-1"],
	["r-1", "r-1"],
	Array.from({ length: 1000 }, (_, n) => `r-${n}`),
	Array.from({ length: 1001 }, (_, n) => `r-${n}`),
	Array.from({ length: 1001 }, () => ""),
	[""],
	["r-1", ""],
	[5],
	["r-1", null, "x".repeat(65)],
	[undefined],
	"r-1",
	null,
	undefined,
	{},
	{ 0: "r-1", length: 1 },
];
