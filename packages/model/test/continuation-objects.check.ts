/**
 * Reads every case of the named schemas from continuation-objects.cases.json, as zod answered it
 * before the move (AGT-391), and gives back each case Valibot answers differently.
 */
import * as v from "valibot";
import cases from "./continuation-objects.cases.json" with { type: "json" };
import { type ObjectName, objectCases } from "./continuation-objects.corpus";
import { digest } from "./continuation-schema.corpus";

export const RANDOM_PER_SCHEMA = 250;

export function differences(schemas: Partial<Record<ObjectName, v.GenericSchema>>) {
	const inputs = objectCases(RANDOM_PER_SCHEMA);
	if (inputs.length !== cases.length) throw new Error("The corpus no longer matches its recording");
	const wrong = [];
	let checked = 0;
	for (const [index, { schema, input }] of inputs.entries()) {
		const valibot = schemas[schema];
		if (!valibot) continue;
		checked++;
		const read = v.safeParse(valibot, input);
		const got = read.success
			? { ok: digest(read.output) }
			: {
					problems: read.issues.map((issue) => [
						(issue.path ?? []).map((item) => String(item.key)).join("."),
						issue.message,
					]),
				};
		if (JSON.stringify(got) !== JSON.stringify(cases[index]))
			wrong.push({ index, schema, input, got, zod: cases[index] });
	}
	return { checked, wrong };
}
