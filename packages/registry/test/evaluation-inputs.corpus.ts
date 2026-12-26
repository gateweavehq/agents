/**
 * What an evaluation run might hand the registry: edit revisions, installation bindings and the hash
 * it observed. What zod kept of each, or the error it threw, was recorded on the parent of the
 * commit that moved these readers to Valibot (AGT-391) in evaluation-inputs.cases.json, in this
 * order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const EMOJI = "\u{1F600}";
const hex = (length: number) => "a".repeat(length);

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, ...OTHER);
	return out;
}

const hashes = (length: number) => [
	hex(length),
	hex(length - 1),
	hex(length + 1),
	hex(length).toUpperCase(),
	`${hex(length)}\n`,
	` ${hex(length)}`,
	"",
	5,
	null,
	undefined,
];

export const EVALUATION_INPUTS = {
	evaluationEditRevision: [...hashes(32), ...OTHER],
	evaluationInstallationBinding: cases(
		{ installationId: "123", connection: "c1", epoch: "e1" },
		{
			installationId: [
				"",
				"x".repeat(64),
				"x".repeat(65),
				EMOJI.repeat(32),
				EMOJI.repeat(33),
				5,
				null,
				undefined,
			],
			connection: [
				"",
				"x".repeat(100),
				"x".repeat(101),
				EMOJI.repeat(50),
				EMOJI.repeat(51),
				5,
				null,
				undefined,
			],
			epoch: ["", "x".repeat(100), "x".repeat(101), EMOJI.repeat(51), 5, null, undefined],
		},
	),
	observedOutcomeHash: [...hashes(64), ...OTHER],
} satisfies Record<string, readonly unknown[]>;

export type EvaluationInput = keyof typeof EVALUATION_INPUTS;
