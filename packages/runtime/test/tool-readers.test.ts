import * as v from "valibot";
import { expect, it } from "vitest";
import { toolSchemasForTest } from "../src/tools";
import recordings from "./tool-readers.cases.json";
import { MAIL_SCOPE, TOOL_INPUTS, type ToolInput } from "./tool-readers.corpus";

const { trackWorkspaces, trackYou, closedReadMetadata, mailDraftBinding } = toolSchemasForTest;
const schema = (s: v.GenericSchema) => (input: unknown) => {
	const read = v.safeParse(s, input);
	if (!read.success) throw new Error("refused");
	return read.output;
};
const READERS: Record<ToolInput, (input: unknown) => unknown> = {
	trackWorkspaces: schema(trackWorkspaces),
	trackYou: schema(trackYou),
	closedReadMetadata: schema(closedReadMetadata),
	readEmail: mailDraftBinding("read_email", MAIL_SCOPE),
	reply: mailDraftBinding("reply", MAIL_SCOPE),
};

/** Each object with the order of its keys, which JSON alone would not show for one left undefined. */
const deep = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(deep)
		: typeof value === "object" && value !== null
			? {
					keys: Object.keys(value),
					...Object.fromEntries(Object.entries(value).map(([key, each]) => [key, deep(each)])),
				}
			: value;

// Track's answers and a tool's metadata are read for what was kept; a Mail tool's arguments for what
// was kept or the one sentence a refusal says.
it("reads Track's answers, Mail's arguments and tools' metadata as zod did", () => {
	const answers = (Object.entries(TOOL_INPUTS) as [ToolInput, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				try {
					return { kept: deep(READERS[name](value)) };
				} catch (error) {
					const said = (error as Error).message;
					return { kept: false, said: said === "refused" ? null : said };
				}
			}),
	);
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
