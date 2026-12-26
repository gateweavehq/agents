import {
	maxLength,
	minLength,
	pipe,
	string,
	type ZodIssue,
	zodIssue,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";

/** A workspace's slug, as every workspace's server functions take it. */
export const workspaceSlug = pipe(string(), minLength(1));

/** The id of a row the registry keeps: an agent, a repository, a memory. */
export const rowId = pipe(string(), minLength(1), maxLength(64));

/**
 * A server function's validator from a Valibot schema. When it refuses, TanStack Start sends the
 * list of problems as the error's message, as JSON, and pages show that message. This list is in
 * zod's words, as the validators wrote it before they moved, and never repeats the input, which
 * Valibot's own problems carry in full. Pass every Valibot validator through it: a test refuses a
 * bare one.
 */
/** A Standard Schema, the form TanStack Start reads a validator in, that refuses in zod's words. */
export type ZodShapedValidator<T extends v.GenericSchema> = {
	readonly "~standard": {
		readonly version: 1;
		readonly vendor: string;
		readonly types?: { readonly input: v.InferInput<T>; readonly output: v.InferOutput<T> };
		readonly validate: (
			value: unknown,
		) => { readonly value: v.InferOutput<T> } | { readonly issues: readonly ZodIssue[] };
	};
};

export function zodShapedValidator<T extends v.GenericSchema>(schema: T): ZodShapedValidator<T> {
	return {
		"~standard": {
			version: 1,
			vendor: "gateweave",
			validate(value) {
				const read = v.safeParse(schema, value);
				return read.success ? { value: read.output } : { issues: read.issues.map(zodIssue) };
			},
		},
	};
}
