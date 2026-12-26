/**
 * Values the registry might be handed as an installation, a connection or a repository's external
 * id. What zod's `z.string().min(1).max(100)` and `z.string().min(1)` made of each (the value, or
 * the message of the ZodError .parse threw) was recorded at 39e26a1 (AGT-391) in
 * registry-keys.cases.json, in this order.
 */
const EMOJI = "\u{1F600}";

export const REGISTRY_KEY_VALUES: readonly unknown[] = [
	"r-1",
	"123456789",
	"",
	" ",
	"x".repeat(99),
	"x".repeat(100),
	"x".repeat(101),
	EMOJI.repeat(100),
	EMOJI.repeat(101),
	"\uD800".repeat(101),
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
	{ length: 101 },
];
