/**
 * What an evaluation keeps of a run: whether its expectation is set, the revision the run started
 * from, the runtime's policies, and the setup manifest it pins. What zod made of each (its
 * problems, or the value kept) was recorded on the parent of the commit that added this file
 * (AGT-391) in evaluation.cases.json, in this order.
 */
import { EVALUATION_RUNNER_POLICY, EVALUATION_TOOL_POLICY } from "../src/evaluation-draft";
import { MODEL_PROVIDERS } from "../src/vocabulary";
import { counts, sized } from "./runs.corpus";

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const hex = (n: number, char = "a") => char.repeat(n);
const HEX_32: readonly unknown[] = [
	hex(32),
	hex(31),
	hex(33),
	hex(32, "A"),
	hex(32, "g"),
	` ${hex(32)}`,
	"",
];
const COMMITS: readonly unknown[] = [
	hex(40),
	hex(64),
	hex(39),
	hex(41),
	hex(63),
	hex(65),
	hex(40, "F"),
	"",
];
const SHA256: readonly unknown[] = [hex(64), hex(63), hex(65), hex(64, "A"), `${hex(63)}z`, ""];

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
function cases(
	good: () => Record<string, unknown>,
	pools: Record<string, readonly unknown[]>,
): unknown[] {
	const out: unknown[] = [good()];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good(), [key]: item });
	}
	for (const key of Object.keys(good())) {
		const value: Record<string, unknown> = good();
		delete value[key];
		out.push(value);
	}
	out.push({ ...good(), extra: "kept out" });
	out.push(...OTHER);
	return out;
}

export function expectations(): unknown[] {
	return cases(() => ({ configured: true, editRevision: hex(32) }), {
		configured: [false, "true", 1, ...OTHER],
		editRevision: [...HEX_32, ...OTHER],
	});
}

export function revisions(): unknown[] {
	return cases(() => ({ repositoryId: "R_1", commit: hex(40) }), {
		repositoryId: sized(100),
		commit: [...COMMITS, ...OTHER],
	});
}

export function policies(): unknown[] {
	const out = cases(
		() => ({ toolPolicy: EVALUATION_TOOL_POLICY, runnerPolicy: EVALUATION_RUNNER_POLICY }),
		{ toolPolicy: sized(100), runnerPolicy: sized(100) },
	);
	out.push({ toolPolicy: "", runnerPolicy: "", other: 1 });
	return out;
}

const instructions = () => ({ assetId: "asset-1", version: 2, hash: hex(64) });
const manifest = () => ({
	version: 1,
	engine: "gateweave",
	provider: "anthropic",
	model: "claude-sonnet-4",
	instructions: instructions(),
	toolPolicy: EVALUATION_TOOL_POLICY,
	runnerPolicy: EVALUATION_RUNNER_POLICY,
	digest: hex(64),
});
export function manifests(): unknown[] {
	const out = cases(manifest, {
		version: [2, 0, "1", 1.5, ...OTHER],
		engine: ["Gateweave", "custom", "", ...OTHER],
		provider: [...MODEL_PROVIDERS, "Anthropic", "", ...OTHER],
		model: [
			"gpt-4o",
			"a model",
			"model\u00e9",
			"https://evil.example/model",
			"a://b",
			":/",
			"",
			" ",
			"x".repeat(200),
			"x".repeat(201),
			`${"x".repeat(199)} `,
			"://",
			` ${"x".repeat(200)}://`,
			...OTHER,
		],
		instructions: [
			...cases(instructions, {
				assetId: sized(64),
				version: counts(1, 10),
				hash: [...SHA256, ...OTHER],
			}),
		],
		toolPolicy: ["custom", "", ...OTHER],
		runnerPolicy: ["custom", "", ...OTHER],
		digest: [...SHA256, ...OTHER],
	});
	out.push({ ...manifest(), prompt: "private", version: 2 });
	out.push({ ...manifest(), model: "", digest: "" });
	return out;
}

export type EvaluationCase = {
	schema: "expectation" | "revision" | "policy" | "manifest";
	value: unknown;
};

export function evaluationCases(): EvaluationCase[] {
	const of = (schema: EvaluationCase["schema"], values: readonly unknown[]) =>
		values.map((value) => ({ schema, value }));
	return [
		...of("expectation", expectations()),
		...of("revision", revisions()),
		...of("policy", policies()),
		...of("manifest", manifests()),
	];
}
