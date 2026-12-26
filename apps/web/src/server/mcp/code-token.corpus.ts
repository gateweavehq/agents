/**
 * Payloads a code token might carry, for the check of what a token says; whether zod took each,
 * and a digest of what it gave back, were recorded at 82e5fb9 (AGT-391) in code-token.cases.json,
 * in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, "5", 5, [], {}, Number.NaN];
const SHA = "a".repeat(40);

const payload = (fields: Record<string, unknown> = {}) => ({
	aud: "read_file",
	uid: "user-1",
	cid: "client-1",
	cons: "consent-1",
	inst: "100",
	repo: "repo-1",
	ext: "7",
	grant: "grant-1",
	pr: 5,
	head: SHA,
	base: "b".repeat(40),
	opts: "",
	at: 0,
	exp: 1_800_000_000_000,
	...fields,
});

const texts: readonly unknown[] = ["", " ", "\u{1F600}", "x".repeat(5000), ...OTHER];
const shas: readonly unknown[] = [
	SHA,
	"0123456789abcdef0123456789abcdef01234567",
	"A".repeat(40),
	"a".repeat(39),
	"a".repeat(41),
	`${"a".repeat(40)}\n`,
	"g".repeat(40),
	...OTHER,
];
const whole: readonly unknown[] = [
	0,
	1,
	-1,
	1.5,
	2 ** 53,
	Number.MAX_SAFE_INTEGER,
	Number.POSITIVE_INFINITY,
	...OTHER,
];

const fields: Record<string, readonly unknown[]> = {
	aud: ["read_pull_request_diff", "read_file ", "READ_FILE", ...OTHER],
	uid: texts,
	cid: texts,
	cons: texts,
	inst: texts,
	repo: texts,
	ext: texts,
	grant: texts,
	pr: whole,
	head: shas,
	base: shas,
	opts: texts,
	at: whole,
	exp: [0, -1, 1.5, 2 ** 60, Number.POSITIVE_INFINITY, ...OTHER],
};

export function codeTokenPayloads(): unknown[] {
	const payloads: unknown[] = [payload()];
	for (const [field, values] of Object.entries(fields)) {
		for (const value of values) payloads.push(payload({ [field]: value }));
		payloads.push(Object.fromEntries(Object.entries(payload()).filter(([key]) => key !== field)));
	}
	payloads.push(
		{ ...payload(), extra: "kept?" },
		// As JSON.parse reads it: an own key named __proto__.
		JSON.parse(`{"__proto__":{"pr":9},${JSON.stringify(payload()).slice(1)}`),
		...OTHER,
	);
	return payloads;
}
