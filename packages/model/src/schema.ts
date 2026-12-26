import * as v from "valibot";

export { type ZodIssue, zodIssue, zodUrlExpected } from "./zod-issue";

import { ZOD_INSTANCEOF, ZOD_UNPATHED, type ZodIssue, zodIssue, zodUrlExpected } from "./zod-issue";

/**
 * Schemas on Valibot with zod's words and zod's behaviour where the two differ, so every refusal a
 * person or an API client reads stays as it was (AGT-391). The same builder as Gateweave ID's
 * apps/web/src/lib/schema.ts, with Forms' number checks added: fix both. Import it from this file; the package index leaves it out,
 * since its names (`string`, `object`, `array`) are plain.
 */

/** What zod called the type of a value it was given. */
function received(input: unknown): string {
	switch (typeof input) {
		case "number":
			if (Number.isNaN(input)) return "NaN";
			return Number.isFinite(input) ? "number" : String(input);
		case "object": {
			if (input === null) return "null";
			if (Array.isArray(input)) return "array";
			const prototype = Object.getPrototypeOf(input);
			if (prototype !== Object.prototype && prototype !== null && "constructor" in input) {
				return (input.constructor as { name: string }).name;
			}
			return "object";
		}
		default:
			return typeof input;
	}
}

function primitive(value: unknown): string {
	if (typeof value === "string") return `"${value}"`;
	return `${value}`;
}

type Message = string | ((issue: v.BaseIssue<unknown>) => string);

/** A value of the wrong type: `Invalid input: expected string, received number`. */
const expected =
	(type: string) =>
	(issue: v.BaseIssue<unknown>): string =>
		`Invalid input: expected ${type}, received ${received(issue.input)}`;

/** The start of zod's words about a length. Another value that has a `length` was "unknown", without a unit. */
const lengthWords = (input: unknown, bound: string): string => {
	if (typeof input === "string") return `expected string to have ${bound} characters`;
	if (Array.isArray(input)) return `expected array to have ${bound} items`;
	return `expected unknown to be ${bound}`;
};

const INVALID_INPUT = "Invalid input";
const INVALID_EMAIL = "Invalid email address";
const UNRECOGNIZED = "Unrecognized key";
const NONOPTIONAL = "Invalid input: expected nonoptional, received undefined";

export const string = (message?: Message) => v.string(message ?? expected("string"));
export const boolean = () => v.boolean(expected("boolean"));
/** zod's `z.null()`. */
export const nullValue = () => v.null(expected("null"));
export const unknown = () => v.unknown();
/** zod's `z.never()`: nothing passes, and what came is named as zod named it. */
export const never = () => v.never(expected("never"));

/**
 * Numbers as zod checked them, taken from Gateweave Forms' packages/schema/src/shape.ts: finite only,
 * so `Infinity` and `NaN` are "expected number" and no bound is checked after it.
 */
export const number = (message?: string) =>
	v.pipe(
		// Expecting "number", so a problem names the type even under a form's own message.
		Object.assign(
			v.custom<number>(
				(input) => typeof input === "number" && Number.isFinite(input),
				message ?? expected("number"),
			),
			{ expects: "number" },
		),
		// What a JSON Schema writer cannot read from the check above.
		v.metadata({ type: "number" }),
	);

/**
 * zod's `.int()`: a whole number within the safe range, which zod named "int". zod stops at a number
 * that is not whole, so 1.5 under `min(2)` is "expected int" alone. Valibot's pipe goes on after a
 * failed check but stops before a transformation, so a transformation that changes nothing comes
 * straight after the whole-number check. The range checks after it go on, as zod's did.
 */
/** The builder's own transforms, which stand for zod checks rather than for a zod `.transform`. */
const CHECKS = new WeakSet<object>();
const asCheck = <T extends object>(action: T): T => {
	CHECKS.add(action);
	return action;
};

/**
 * Whether a pipe item is what zod called a transform: zod wrote no default for a value with one
 * inside, since a default is an output and the input differs. `trim` and `toLowerCase` were checks
 * that rewrite the value, not transforms.
 */
export const zodTransform = (item: { type: string }): boolean =>
	(item.type === "transform" || item.type === "raw_transform") && !CHECKS.has(item);

export const integer = (message?: string) =>
	v.pipe(
		number(message),
		v.integer(message ?? expected("int")),
		asCheck(v.transform((whole: number) => whole)),
		v.minValue(
			Number.MIN_SAFE_INTEGER,
			message ?? `Too small: expected int to be >=${Number.MIN_SAFE_INTEGER}`,
		),
		v.maxValue(
			Number.MAX_SAFE_INTEGER,
			message ?? `Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`,
		),
	);

/**
 * Whether zod would still have run a refinement after these issues. A failed check (a length, a
 * pattern, a bound, a link) let zod go on; a wrong type, an option not on the list, a number that
 * is not whole, a list over its maximum (measured before its items) or a problem a transform added
 * itself stopped it. A raw transform that names what it expected (the link checks, `zodUrlExpected`)
 * stands for a zod check, and goes on as one.
 */
function zodWouldGoOn(issues: readonly v.BaseIssue<unknown>[] | undefined): boolean {
	return (issues ?? []).every(
		(issue) =>
			(issue.kind === "validation" &&
				issue.type !== "integer" &&
				!(issue.type === "max_length" && Array.isArray(issue.input))) ||
			(issue.kind === "transformation" &&
				(issue.type !== "raw_transform" || issue.expected !== null)),
	);
}

/**
 * zod's `.refine(requirement, { message, path })` on an object: it ran on what the fields held, even
 * when a field had failed a check, unless a field's type was wrong.
 */
export function refine<T extends Record<string, unknown>>(
	requirement: (input: T) => boolean,
	message: string,
	path: readonly string[],
) {
	return v.forward(
		v.rawCheck<T>(({ dataset, addIssue }) => {
			if (!(dataset.typed || zodWouldGoOn(dataset.issues))) return;
			if (!requirement(dataset.value as T)) addIssue({ message });
		}),
		path as never,
	);
}

/**
 * zod's `.refine` on any value, or its `.superRefine` adding one problem: `problem` says what is
 * wrong, or null. It runs, as zod's did, after a failed check but not after a problem that stopped
 * zod (`zodWouldGoOn`), and on what the value held then. With a path, the problem is there.
 */
export function refineWith<T>(problem: (input: T) => string | null, path: readonly string[] = []) {
	const action = v.rawCheck<T>(({ dataset, addIssue }) => {
		if (!(dataset.typed || zodWouldGoOn(dataset.issues))) return;
		const message = problem(dataset.value as T);
		if (message !== null) addIssue({ message });
	});
	return path.length === 0
		? action
		: (v.forward(action as never, path as never) as unknown as typeof action);
}

/** One problem a `refineAll` finds: its message, and where it is, as keys and indexes. */
export type Problem = { message: string; path?: readonly PropertyKey[] };

/**
 * zod's `.superRefine` adding any number of problems, each at a path of its own. It runs when
 * `refineWith` would, on what the value held then.
 */
export function refineAll<T>(problems: (input: T) => readonly Problem[]) {
	return v.rawCheck<T>(({ dataset, addIssue }) => {
		if (!(dataset.typed || zodWouldGoOn(dataset.issues))) return;
		for (const { message, path = [] } of problems(dataset.value as T)) {
			// zodIssue reads only each step's key.
			const steps = path.map((key) => ({
				type: "unknown",
				origin: "value",
				input: undefined,
				key,
			}));
			addIssue(
				steps.length ? { message, path: steps as never } : { message, expected: ZOD_UNPATHED },
			);
		}
	});
}

/** zod's `.min`, `.max` and `.positive` on a number, in its words unless given others. */
export const minValue = (n: number, message?: string) =>
	v.minValue<number, number, string>(n, message ?? `Too small: expected number to be >=${n}`);
export const maxValue = (n: number, message?: string) =>
	v.maxValue<number, number, string>(n, message ?? `Too big: expected number to be <=${n}`);
export const gtValue = (n: number, message?: string) =>
	v.gtValue<number, number, string>(n, message ?? `Too small: expected number to be >${n}`);

type Lengthable = string | unknown[];
type LengthDataset<T> = v.OutputDataset<T, v.BaseIssue<unknown>>;

/**
 * zod counted a text's length in code points, so an emoji is one character, and a list's in items;
 * Valibot's `minLength` and `maxLength` count UTF-16 units, so one emoji is two. The action keeps
 * Valibot's `type`, which `pipe` looks for, and measures text with `minCodePoints` or
 * `maxCodePoints`, which count as zod did: a valid surrogate pair is one, a lone surrogate one.
 */
function measured<T extends Lengthable, A extends { "~run": (...args: never[]) => unknown }>(
	items: A,
	text: v.GenericValidation<string>,
): A {
	return {
		...items,
		"~run"(dataset: LengthDataset<T>, config: v.Config<v.BaseIssue<unknown>>) {
			if (typeof dataset.value === "string") {
				return text["~run"](dataset as unknown as LengthDataset<string>, config);
			}
			return (items as unknown as v.GenericValidation<T>)["~run"](dataset, config);
		},
	};
}

/** zod measured the length of whatever kind of value it had, and named that kind. */
export const minLength = <T extends Lengthable>(n: number, message?: Message) => {
	const words: Message = message ?? ((issue) => `Too small: ${lengthWords(issue.input, `>=${n}`)}`);
	return measured<T, v.MinLengthAction<T, number, Message>>(
		v.minLength<T, number, Message>(n, words),
		v.minCodePoints<string, number, Message>(n, words),
	);
};
export const maxLength = <T extends Lengthable>(n: number, message?: Message) => {
	const words: Message = message ?? ((issue) => `Too big: ${lengthWords(issue.input, `<=${n}`)}`);
	return measured<T, v.MaxLengthAction<T, number, Message>>(
		v.maxLength<T, number, Message>(n, words),
		v.maxCodePoints<string, number, Message>(n, words),
	);
};

/**
 * zod's `.length(n)`: a value shorter or longer than `n` is too small or too big, "exactly" `n`.
 * One action of two checks, of which only one can fail.
 */
export const length = <T extends Lengthable>(n: number) => {
	const shorter = minLength<T>(
		n,
		(issue) => `Too small: ${lengthWords(issue.input, `exactly ${n}`)}`,
	);
	const longer = maxLength<T>(n, (issue) => `Too big: ${lengthWords(issue.input, `exactly ${n}`)}`);
	return {
		...shorter,
		"~run"(dataset: LengthDataset<T>, config: v.Config<v.BaseIssue<unknown>>) {
			return longer["~run"](shorter["~run"](dataset, config), config);
		},
	};
};

/**
 * zod's `z.url()` without options: it read the text trimmed as a link of any protocol, kept it
 * trimmed and without tabs or line breaks when it was one (the URL parser drops them wherever they
 * are), and refused it as "Invalid URL" otherwise, as it came. Put it before any length, which zod
 * measured on what it kept.
 */
export const link = () =>
	v.rawTransform<string, string>(({ dataset, addIssue }) => {
		const text = dataset.value.trim();
		if (URL.parse(text)) return text.replace(/[\t\n\r]/g, "");
		addIssue({ message: "Invalid URL", expected: zodUrlExpected() });
		return dataset.value;
	});

/** zod's `.regex` without a message. */
export const matching = (regex: RegExp, message?: string) =>
	v.regex<string, Message>(regex, message ?? `Invalid string: must match pattern ${regex}`);

// zod 4.6.7's `z.iso.datetime()`: a calendar date, then a time with seconds and "Z" (core
// regexes.js, `datetime({})`).
const ISO_DATE =
	"(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))";
const ISO_DATE_TIME = new RegExp(
	`^${ISO_DATE}T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$`,
);

/** zod's `z.iso.datetime({ precision })` for a precision above 0: seconds and that many digits. */
const isoDateTimeOf = (precision: number) =>
	new RegExp(`^${ISO_DATE}T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d\\.\\d{${precision}}(?:Z))$`);

/**
 * zod's `z.iso.datetime()`, or with `{ precision }` when given one, in its words. Its problem names
 * the format `datetime`, as zod's did: the check keeps Valibot's regex but under its own type.
 */
export const isoDateTime = (precision?: number) => {
	const pattern = precision === undefined ? ISO_DATE_TIME : isoDateTimeOf(precision);
	return v.pipe(string(), format(v.regex(pattern, "Invalid ISO datetime"), "iso_date_time"));
};

// zod 4.6.7's `z.uuid()`: any version from 1 to 8, the RFC variant, or the nil and max ids.
const UUID =
	/^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;

/** zod's `z.uuid()`, in its words. */
/**
 * Valibot's regex under the type of one of zod's string formats, so its problem names the format
 * zod did (`zodIssue`): `uuid` or `datetime` rather than `regex`.
 */
function format<T extends v.RegexAction<string, string>>(action: T, type: string): T {
	return { ...action, type } as unknown as T;
}

export const uuid = () => v.pipe(string(), format(v.regex(UUID, "Invalid UUID"), "uuid_format"));

/**
 * zod's `z.instanceof(cls)`: anything not made by `cls` is "Invalid input", and no check after it
 * runs.
 */
export const instance = <T>(cls: abstract new (...args: never[]) => T) =>
	Object.assign(
		v.custom<T>((input) => input instanceof cls, INVALID_INPUT),
		{ expects: ZOD_INSTANCEOF },
	);

/** zod's `.refine`. */
export const check = <T>(requirement: (value: T) => boolean, message: string) =>
	v.check<T, string>(requirement, message);

export const picklist = <const T extends readonly [string | number, ...(string | number)[]]>(
	values: T,
) =>
	v.picklist(values, () =>
		values.length === 1
			? `Invalid input: expected ${primitive(values[0])}`
			: `Invalid option: expected one of ${values.map(primitive).join("|")}`,
	);

/** zod's `z.literal(true)` or `z.literal(false)`, in its words. */
export const booleanLiteral = <const T extends boolean>(value: T) =>
	picklist([value as unknown as string]) as unknown as v.GenericSchema<T, T>;

export const array = <T extends v.GenericSchema>(item: T) => v.array(item, expected("array"));

/** zod's address pattern, so ID accepts exactly what it did. */
const EMAIL =
	/^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

/**
 * zod's `z.email(message)`, and `.max(limit)` after it: the message stands for every problem with
 * the value, a wrong type and a long one too, as zod had it.
 */
export const email = (message?: string, limit?: number) =>
	limit === undefined
		? v.pipe(string(message), v.regex(EMAIL, message ?? INVALID_EMAIL))
		: v.pipe(
				string(message),
				v.regex(EMAIL, message ?? INVALID_EMAIL),
				maxLength<string>(limit, message),
			);

/**
 * A copy of `base` that runs `run` instead. Valibot 1.6.0 builds `~standard` once per schema, with a
 * closure over that schema's own `~run`, so a copy must get its own: callers that go through
 * Standard Schema (better-call, TanStack Start's validator) would otherwise reach the original.
 */
type Run = (dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => unknown;

function withRun<T extends v.GenericSchema>(base: T, run: Run): T {
	const copy = Object.create(base) as T;
	Object.defineProperty(copy, "~run", { value: run });
	Object.defineProperty(copy, "~standard", {
		value: {
			version: 1,
			vendor: "valibot",
			validate: (value: unknown) => run({ value }, v.getGlobalConfig()),
		},
	});
	return copy;
}

/**
 * `v.pipe`, with two things zod did that Valibot does not:
 * - it measured a length even when the value was of the wrong type, as long as it had one;
 * - it measured a list against its maximum before it read the items: a list that is too long gets
 *   that one problem, and nothing about its items or the checks after it.
 */
export const pipe = ((
	...items: [v.GenericSchema, ...v.PipeItem<unknown, unknown, v.BaseIssue<unknown>>[]]
) => {
	const piped = (v.pipe as unknown as (...all: unknown[]) => v.GenericSchema)(...items);
	const lengths = items
		.slice(1)
		.filter(
			(item) => item.type === "min_length" || item.type === "max_length",
		) as v.GenericValidation[];
	if (lengths.length === 0) return piped;
	const ceilings = lengths.filter((item) => item.type === "max_length");
	// zod's `.transform` stopped at a wrong type, so a length after one is not measured on it.
	const stop = items.findIndex((item, index) => index > 0 && item.type === "transform");
	const measured = stop === -1 ? lengths : lengths.filter((item) => items.indexOf(item) < stop);
	const list = items[0].type === "array";
	const schema = withRun(
		piped as v.GenericSchema,
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => {
			const input = dataset.value as { length?: unknown } | null | undefined;
			if (list && Array.isArray(input)) {
				const over = ceilings.flatMap(
					(action) => action["~run"]({ typed: true, value: input }, config).issues ?? [],
				);
				if (over.length > 0) return { typed: false, value: input, issues: over };
			}
			const out = piped["~run"](dataset, config);
			if (out.typed || input === null || input === undefined || input.length === undefined) {
				return out;
			}
			// Measured already: the checks ran, and a transform after them left the value untyped.
			if (out.issues?.some((issue) => issue.kind === "validation" && !issue.path)) return out;
			for (const action of measured) {
				const length = action["~run"]({ typed: true, value: input }, config);
				if (length.issues) {
					const found = out as { issues?: v.BaseIssue<unknown>[] };
					found.issues = [...(found.issues ?? []), ...length.issues];
				}
			}
			return out;
		},
	);
	return schema;
}) as unknown as typeof v.pipe;

/**
 * Whether zod 4.6.7 stopped an option of a union at this problem: a wrong type, and a list over its
 * maximum (its other length and pattern checks went on).
 */
const zodStops = (issue: v.BaseIssue<unknown>) =>
	issue.kind === "schema" || (issue.type === "max_length" && Array.isArray(issue.input));

/**
 * zod's `z.union`: the first option that takes the value gives it back. Otherwise, if exactly one
 * option failed without stopping, its problems are the answer; if not, one problem, "Invalid input",
 * that lists every option's problems.
 */
export function union<const T extends readonly [v.GenericSchema, ...v.GenericSchema[]]>(
	options: T,
) {
	return withRun(
		v.union(options, INVALID_INPUT),
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => {
			const results = options.map(
				(option) =>
					option["~run"]({ value: dataset.value }, config) as v.OutputDataset<
						unknown,
						v.BaseIssue<unknown>
					>,
			);
			const taken = results.find((result) => !result.issues);
			if (taken) return taken;
			const going = results.filter((result) => !result.issues?.some(zodStops));
			if (going.length === 1) return going[0];
			// zod listed every option's problems, each list in its order, under the one problem.
			const issue: v.BaseIssue<unknown> = {
				kind: "schema",
				type: "union",
				input: dataset.value,
				expected: null,
				received: received(dataset.value),
				message: INVALID_INPUT,
				requirement: results.map((result) => result.issues ?? []),
			};
			return { typed: false, value: dataset.value, issues: [issue] };
		},
	);
}

/**
 * zod's `z.discriminatedUnion(key, options)`: anything but an object is "expected object"; an
 * object whose `key` names no option is refused at that key, naming the options; otherwise the
 * option it names answers alone.
 */
export function discriminatedUnion<const K extends string, const T extends v.VariantOptions<K>>(
	key: K,
	options: T,
) {
	// An option may itself be a discriminated union on the key, as zod's could: its values count.
	type Option = { entries?: Record<string, { literal: string }>; options?: Option[] };
	const valuesOf = (option: Option): string[] =>
		option.entries
			? [(option.entries[key] as { literal: string }).literal]
			: (option.options ?? []).flatMap(valuesOf);
	const named = options.flatMap((option) =>
		valuesOf(option as unknown as Option).map((value) => [value, option] as const),
	);
	const values = named.map(([value]) => value);
	return withRun(
		v.variant(key, options, expected("object")),
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => {
			const input = dataset.value;
			const base = { kind: "schema" as const, input, received: received(input), path: undefined };
			if (!input || typeof input !== "object" || Array.isArray(input)) {
				const issue = {
					...base,
					type: "discriminated_object",
					expected: "object",
					message: expected("object")({ input } as v.BaseIssue<unknown>),
				};
				return { typed: false, value: input, issues: [issue] };
			}
			const value = (input as Record<string, unknown>)[key];
			const option = named.find(([name]) => name === value)?.[1];
			if (option) return option["~run"]({ value: input }, config);
			const issue = {
				...base,
				type: "discriminator",
				input: value,
				received: received(value),
				expected: key,
				requirement: values,
				path: [{ type: "object", origin: "value", input, key, value }],
				message: `Invalid discriminator value. Expected ${values.map((name) => `'${name}'`).join(" | ")}`,
			};
			return { typed: false, value: input, issues: [issue] };
		},
	);
}

/** zod refused an array where it wanted an object or a record; Valibot's take one. */
function noArray<T extends v.GenericSchema>(schema: T, type = "object"): T {
	const refuse = v.custom(() => false, expected(type));
	const guarded = withRun(
		schema as T,
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) =>
			Array.isArray(dataset.value)
				? refuse["~run"](dataset, config)
				: schema["~run"](dataset, config),
	);
	return guarded;
}

/**
 * zod's test of a plain object: one whose constructor, if it has one, is a function whose prototype
 * has its own `isPrototypeOf`, as Object's does. A Date, a Map or a class's instance is not.
 */
function zodPlainObject(input: object): boolean {
	const made = (input as { constructor?: unknown }).constructor;
	if (made === undefined || typeof made !== "function") return true;
	const prototype = (made as { prototype?: unknown }).prototype;
	if (!prototype || typeof prototype !== "object") return false;
	return Object.hasOwn(prototype, "isPrototypeOf");
}

/**
 * zod's `z.record(key, value)`. Only a plain object is a record. Each enumerable key is checked in
 * turn, its symbols after its names: one the key schema refuses is a single "Invalid key in record"
 * problem holding the key's own problems, and its value is not read; otherwise the value's problems
 * are under the key.
 */
export const record = <K extends v.GenericSchema<string, string>, T extends v.GenericSchema>(
	key: K,
	value: T,
) => {
	const base = v.record(key, value, expected("record"));
	const notRecord = v.custom(() => false, expected("record"));
	const checked = withRun(
		base,
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => {
			const input = dataset.value;
			if (!input || typeof input !== "object" || Array.isArray(input))
				return base["~run"](dataset, config);
			if (!zodPlainObject(input)) return notRecord["~run"](dataset, config);
			const entries = input as Record<PropertyKey, unknown>;
			const issues: v.BaseIssue<unknown>[] = [];
			const output: Record<string, unknown> = {};
			let typed = true;
			const symbols = Object.getOwnPropertySymbols(entries).filter((symbol) =>
				Object.prototype.propertyIsEnumerable.call(entries, symbol),
			);
			for (const name of [...Object.keys(entries), ...symbols]) {
				if (name === "__proto__") continue;
				const item = entries[name];
				const step = { type: "object", origin: "value", input, key: name, value: item };
				const keyed = key["~run"]({ value: name }, config);
				if (keyed.issues) {
					typed = false;
					issues.push({
						kind: "schema",
						type: "invalid_key",
						input: name,
						expected: null,
						received: typeof name === "symbol" ? String(name) : `"${name}"`,
						message: "Invalid key in record",
						requirement: keyed.issues,
						path: [step],
					} as unknown as v.BaseIssue<unknown>);
					continue;
				}
				const read = value["~run"]({ value: item }, config);
				for (const issue of read.issues ?? []) {
					issues.push({ ...issue, path: [step, ...(issue.path ?? [])] } as v.BaseIssue<unknown>);
				}
				if (!read.typed) typed = false;
				output[keyed.value as string] = read.value;
			}
			return (
				issues.length ? { typed, value: output, issues } : { typed: true, value: output }
			) as v.OutputDataset<v.InferOutput<typeof base>, v.BaseIssue<unknown>>;
		},
	);
	return noArray(checked, "record");
};

/**
 * zod's `.and` of two objects that are not strict: each reads the whole input, the left's
 * problems come before the right's, and what each kept is put together.
 */
export function intersect<A extends v.GenericSchema, B extends v.GenericSchema>(left: A, right: B) {
	const base = v.intersect([left, right]);
	return withRun(base, (dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => {
		const a = left["~run"]({ value: dataset.value }, config);
		const b = right["~run"]({ value: dataset.value }, config);
		const issues = [...(a.issues ?? []), ...(b.issues ?? [])];
		const both = (x: unknown) => typeof x === "object" && x !== null;
		const value =
			both(a.value) && both(b.value) ? { ...(a.value as object), ...(b.value as object) } : a.value;
		return (
			issues.length ? { typed: false, value, issues } : { typed: true, value }
		) as v.OutputDataset<v.InferOutput<typeof base>, v.BaseIssue<unknown>>;
	});
}

type Kind = "strict" | "strip" | "loose";

/**
 * An object, checked as zod did: a missing key is checked against its own schema ("expected string,
 * received undefined"), and an array is not an object. A strict one names every unknown key at once,
 * on the object, after the problems of its keys, and an unknown key stops nothing else. A loose one
 * keeps its unknown keys, as zod's `.loose()` did.
 */
function objectOf<T extends v.ObjectEntries>(kind: Kind, entries: T) {
	const message = (issue: v.BaseIssue<unknown>): string =>
		issue.path?.length ? INVALID_INPUT : expected("object")(issue);
	const typed = kind === "strict" ? v.strictObject(entries, message) : v.object(entries, message);
	const runner = kind === "strip" ? typed : v.looseObject(entries, message);
	const schema = withRun(
		typed as typeof typed,
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => {
			const input = dataset.value;
			const out = runner["~run"](dataset, config) as v.OutputDataset<unknown, v.BaseIssue<unknown>>;
			if (!input || typeof input !== "object") return out;
			const found = out as { issues?: v.BaseIssue<unknown>[] };
			if (found.issues) {
				found.issues = found.issues.flatMap((issue) => {
					const place = issue.path?.length === 1 ? issue.path[0] : undefined;
					const entry = place
						? Object.hasOwn(entries, String(place.key))
							? entries[String(place.key)]
							: undefined
						: undefined;
					// Valibot's own problem for a key that is not there: a key that holds undefined was
					// already read by its schema, and keeps that schema's problems.
					const absent =
						place?.origin === "key" &&
						(input as Record<string, unknown>)[String(place.key)] === undefined;
					if (
						!(place && entry && absent && issue.kind === "schema" && issue.type.endsWith("object"))
					) {
						return [issue];
					}
					const missing = v.safeParse(entry, undefined);
					// zod wanted every key of an object that is not optional, even one that takes anything.
					if (missing.success) return [{ ...issue, message: NONOPTIONAL }];
					return missing.issues.map((inner) => ({
						...inner,
						path: [place, ...(inner.path ?? [])],
					}));
				});
			}
			if (kind !== "strict") return out;
			const keys = Object.keys(input).filter((key) => !Object.hasOwn(entries, key));
			if (keys.length === 0) return out;
			found.issues = [
				...(found.issues ?? []),
				{
					kind: "schema",
					type: "strict_object",
					input,
					expected: "never",
					received: "unknown keys",
					message: `${UNRECOGNIZED}${keys.length > 1 ? "s" : ""}: ${keys.map((key) => `"${key}"`).join(", ")}`,
					// The names as they are: zodIssue reports each one.
					requirement: keys,
					path: undefined,
					issues: undefined,
					lang: config.lang,
					abortEarly: config.abortEarly,
					abortPipeEarly: config.abortPipeEarly,
				},
			];
			return out;
		},
	);
	return noArray(schema);
}

export const strictObject = <T extends v.ObjectEntries>(entries: T) => objectOf("strict", entries);
export const object = <T extends v.ObjectEntries>(entries: T) => objectOf("strip", entries);
export const looseObject = <T extends v.ObjectEntries>(entries: T) => objectOf("loose", entries);

/** A part of the address that is dropped, not refused, when it is not what it should be. */
export const optionalOrDropped = <T extends v.GenericSchema>(schema: T) =>
	v.fallback(v.optional(schema), undefined);

/**
 * A refusal thrown with zod's words: its message is the JSON of zod's problems, indented by two,
 * as a `ZodError`'s message was, and as a caller that shows the message still reads it.
 */
export class ZodShapedError extends Error {
	readonly issues: readonly ZodIssue[];

	constructor(issues: readonly ZodIssue[]) {
		super(JSON.stringify(issues, undefined, 2));
		this.name = "ZodError";
		this.issues = issues;
	}
}

/** zod's `.parse`: the value the schema gives back, or a `ZodShapedError` with zod's problems. */
export function zodParse<T extends v.GenericSchema>(schema: T, input: unknown): v.InferOutput<T> {
	const read = v.safeParse(schema, input);
	if (read.success) return read.output;
	throw new ZodShapedError(read.issues.map(zodIssue));
}

/** zod's `.safeParse`: the value the schema gives back, or zod's problems. */
export function zodSafeParse<T extends v.GenericSchema>(
	schema: T,
	input: unknown,
): { success: true; data: v.InferOutput<T> } | { success: false; error: { issues: ZodIssue[] } } {
	const read = v.safeParse(schema, input);
	return read.success
		? { success: true, data: read.output }
		: { success: false, error: { issues: read.issues.map(zodIssue) } };
}
