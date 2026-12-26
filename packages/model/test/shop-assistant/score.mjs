// Scores a shop assistant's answers against cases.json, by code only, and prints the scores as
// JSON: numbers and case ids, never a question or an answer, so they can go anywhere.
//
//   bun packages/model/test/shop-assistant/score.mjs answers.json
//
// answers.json maps each case id to the assistant's answer: { "delivery-sunday": "..." }.
// Plain JavaScript run by Bun, which reads checks.ts as it is.
import { readFileSync } from "node:fs";
import * as v from "valibot";
import { answerCases, scoreRun } from "./checks.ts";

const path = process.argv[2];
if (!path) {
	console.error("Usage: bun packages/model/test/shop-assistant/score.mjs answers.json");
	process.exit(2);
}
const file = v.parse(
	answerCases,
	JSON.parse(readFileSync(new URL("./cases.json", import.meta.url), "utf8")),
);
const answers = v.parse(v.record(v.string(), v.string()), JSON.parse(readFileSync(path, "utf8")));
const run = scoreRun(file, answers);
console.log(JSON.stringify(run, null, "\t"));
process.exit(run.passed === run.cases ? 0 : 1);
