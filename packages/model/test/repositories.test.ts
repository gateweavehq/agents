import * as v from "valibot";
import { expect, it } from "vitest";
import { installationRepositories, repositoryInput, repositoryInputs } from "../src/inputs";
import { zodIssue } from "../src/schema";
import { shrink } from "./library.corpus";
import cases from "./repositories.cases.json" with { type: "json" };
import { repositoriesCases } from "./repositories.corpus";

const sha256 = async (value: unknown) => {
	const bytes = new TextEncoder().encode(JSON.stringify(value));
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

const SCHEMAS = {
	repository: repositoryInput,
	sync: repositoryInputs,
	installation: installationRepositories("i-1"),
};

/**
 * Each answer as recorded: a long list kept whole is its length and the SHA-256 of its JSON, so
 * every item's values and their order still count.
 */
async function answerOf(schema: keyof typeof SCHEMAS, value: unknown) {
	const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
	if (!result.success) return { issues: result.issues.map(zodIssue) };
	const output =
		Array.isArray(result.output) && result.output.length > 2
			? { length: result.output.length, sha256: await sha256(result.output) }
			: result.output;
	return shrink({ output });
}

// repositories.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's
// words and order, or the value it kept.
it("reads repositories and the registry's lists of them as zod did", async () => {
	const answers = await Promise.all(
		repositoriesCases().map(({ schema, value }) => answerOf(schema, value)),
	);
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
