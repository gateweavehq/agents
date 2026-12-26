import { zodSafeParse } from "@gateweave/agents-model/schema";
import { expect, it } from "vitest";
import { backupStatements } from "../src/backup";
import recordings from "./backup-statements.cases.json";
import { BACKUP_STATEMENTS } from "./backup-statements.corpus";

// What is kept is the statements as given, so their count is compared; a refusal's first problem
// lands in the backup's catalog, so every problem's place and words are compared.
it("reads what a backup sends as zod did", () => {
	const answers = BACKUP_STATEMENTS.map((value) => {
		const read = zodSafeParse(backupStatements, value);
		return read.success
			? { kept: read.data.length }
			: { problems: read.error.issues.map(({ path, message }) => ({ path, message })) };
	});
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
