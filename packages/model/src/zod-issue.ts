import type * as v from "valibot";

/** One problem in zod's words: its fields in zod's order, the path as keys, then the message. */
export type ZodIssue = { [key: string]: unknown; path: PropertyKey[]; message: string };

const SAFE = "Integers must be within the safe integer range.";
const OPTIONS = /^\(|\)$/g;
const EXPECTED = /^Invalid input: expected (\w+),/;
const URL_CHECK = "url";
const URL_PROTOCOL = "url protocol ";

/**
 * What a raw check passes as `expected` when it stands for zod's url check, so its problem reads
 * as zod's: the protocol's pattern when the text is a link with another protocol, none when the
 * text is no link at all.
 */
export const zodUrlExpected = (protocol?: RegExp): string =>
	protocol ? `${URL_PROTOCOL}${protocol.source}` : URL_CHECK;

/**
 * What a raw check passes as `expected` for a problem zod's `.superRefine` added without a path:
 * zod put such a problem's path after its message.
 */
export const ZOD_UNPATHED = "unpathed";

/**
 * What the builder's `instance` passes as `expected`: zod's `z.instanceof` was a check of its own,
 * "Invalid input" with the code "custom", that stopped there.
 */
export const ZOD_INSTANCEOF = "instanceof";

/**
 * A problem as zod reported it, fields in its order. Two readers see this list as JSON: the model,
 * when the ai SDK refuses a tool call, and a page, when a server function's validator refuses its
 * input (TanStack Start sends the list as the error's message). It says what zod said for the
 * checks the builder makes, and never repeats the input.
 */
export function zodIssue(issue: v.BaseIssue<unknown>): ZodIssue {
	// Object keys and array indexes: the only paths the builder's schemas make.
	const path = (issue.path?.map((step) => step.key) ?? []) as PropertyKey[];
	const tail = { path, message: issue.message };
	const n = issue.requirement as number;
	switch (issue.type) {
		case "integer":
			return { expected: "int", format: "safeint", code: "invalid_type", ...tail };
		// The builder's record: a key its key schema refused, with that key's own problems.
		case "invalid_key":
			return {
				code: "invalid_key",
				origin: "record",
				issues: (issue.requirement as v.BaseIssue<unknown>[]).map(zodIssue),
				...tail,
			};
		// The builder measures text in code points, as zod did, and lists in items.
		case "min_length":
		case "max_length":
		case "min_code_points":
		case "max_code_points": {
			const origin = Array.isArray(issue.input)
				? "array"
				: typeof issue.input === "string"
					? "string"
					: "unknown";
			// The builder's `length`, zod's `.length(n)`, says "exactly".
			const exact = / to have exactly /.test(issue.message) ? { exact: true } : {};
			return issue.type.startsWith("min_")
				? { origin, code: "too_small", minimum: n, inclusive: true, ...exact, ...tail }
				: { origin, code: "too_big", maximum: n, inclusive: true, ...exact, ...tail };
		}
		// The safe-integer bounds zod's `.int()` adds, unless a `.min` or `.max` of the same number
		// asked for them in zod's words for a number.
		case "min_value":
			return n === Number.MIN_SAFE_INTEGER &&
				issue.message !== `Too small: expected number to be >=${n}`
				? { code: "too_small", minimum: n, note: SAFE, origin: "int", inclusive: true, ...tail }
				: { origin: "number", code: "too_small", minimum: n, inclusive: true, ...tail };
		case "max_value":
			return n === Number.MAX_SAFE_INTEGER &&
				issue.message !== `Too big: expected number to be <=${n}`
				? { code: "too_big", maximum: n, note: SAFE, origin: "int", inclusive: true, ...tail }
				: { origin: "number", code: "too_big", maximum: n, inclusive: true, ...tail };
		case "gt_value":
			return { origin: "number", code: "too_small", minimum: n, inclusive: false, ...tail };
		case "picklist":
			return {
				code: "invalid_value",
				// Valibot names the options as `("a" | "b")`, each as JSON.
				values: issue.expected
					?.replace(OPTIONS, "")
					.split(" | ")
					.map((option) => JSON.parse(option) as unknown),
				...tail,
			};
		case "check":
			return { code: "custom", ...tail };
		case "raw_check":
		case "raw_transform": {
			// A refine, unless the check said it stands for zod's url check.
			const expected = issue.expected ?? "";
			if (expected === URL_CHECK) return { code: "invalid_format", format: "url", ...tail };
			if (expected.startsWith(URL_PROTOCOL)) {
				const pattern = expected.slice(URL_PROTOCOL.length);
				return {
					code: "invalid_format",
					format: "url",
					note: "Invalid protocol",
					pattern,
					...tail,
				};
			}
			// A refine's problem names its path first; one a transform added names its message first,
			// as does one a superRefine added without a path.
			if (issue.type === "raw_transform" || expected === ZOD_UNPATHED) {
				return { code: "custom", message: issue.message, path };
			}
			return { code: "custom", ...tail };
		}
		// The builder's uuid and datetime checks: a regex each, named as zod's formats.
		case "uuid_format":
		case "iso_date_time":
			return {
				origin: "string",
				code: "invalid_format",
				format: issue.type === "uuid_format" ? "uuid" : "datetime",
				pattern: String(issue.requirement),
				...tail,
			};
		case "regex":
			return {
				origin: "string",
				code: "invalid_format",
				format: "regex",
				pattern: String(issue.requirement),
				...tail,
			};
		// The builder's union when no option took the value and more than one went on: every
		// option's problems, as zod listed them.
		case "union":
			return {
				code: "invalid_union",
				errors: (issue.requirement as v.BaseIssue<unknown>[][]).map((issues) =>
					issues.map(zodIssue),
				),
				...tail,
			};
		// A discriminated union's own problems: no option named, or no object at all.
		case "discriminator":
			return {
				code: "invalid_union",
				errors: [],
				note: "No matching discriminator",
				discriminator: issue.expected,
				options: issue.requirement,
				...tail,
			};
		case "discriminated_object":
			return { code: "invalid_type", expected: "object", ...tail };
		case "strict_object":
			return { code: "unrecognized_keys", keys: issue.requirement, ...tail };
		default: {
			if (issue.type === "custom" && issue.expected === ZOD_INSTANCEOF) {
				return { code: "custom", ...tail };
			}
			// A wrong type, in the builder's words, which name the type zod expected.
			// A builder type check of its own says the type zod named, for a message that does not.
			const own = issue.type === "custom" ? issue.expected : null;
			const expected = EXPECTED.exec(issue.message)?.[1] ?? own ?? issue.type;
			// zod names NaN and an infinite number only where it expected a number.
			if (
				expected === "number" &&
				typeof issue.input === "number" &&
				!Number.isFinite(issue.input)
			) {
				// "NaN", "Infinity" or "-Infinity".
				return { expected, code: "invalid_type", received: String(issue.input), ...tail };
			}
			return { expected, code: "invalid_type", ...tail };
		}
	}
}
