import * as v from "valibot";
import { expect, it } from "vitest";
import { releaseLinkReaders } from "../src/release-links";
import { releaseEventForTest } from "../src/triggers";
import recordings from "./release-readers.cases.json";
import { RELEASE_READERS, type ReleaseReader } from "./release-readers.corpus";

const SCHEMAS: Record<ReleaseReader, v.GenericSchema> = {
	releaseEvent: releaseEventForTest,
	...releaseLinkReaders,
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

// Every refusal here ends in null or false for the caller, so only what is kept, and whether it is,
// are compared.
it("reads release deliveries, mappings, links and receipts as zod did", () => {
	const kept = (Object.entries(RELEASE_READERS) as [ReleaseReader, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				const read = v.safeParse(SCHEMAS[name], value);
				return { kept: read.success ? deep(read.output) : false };
			}),
	);
	const plain = JSON.parse(JSON.stringify(kept)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
