/**
 * The components a model may ask a Gateweave screen to draw, and nothing else (WEB-262).
 *
 * 1. The catalog: each entry names a component and the strict schema of its props. Props are
 *    parsed before anything renders; a key the schema does not name refuses the whole call, so a
 *    model cannot pass `style`, `className` or markup through.
 * 2. The allowed calls: `{ component, props }` with a name from CATALOG_NAMES. Anything else, from
 *    an unknown name to a prop of the wrong shape, renders as plain text: React escapes it, and no
 *    path here sets HTML.
 * 3. The token source: the components use only the semantic Tailwind classes the app's theme file
 *    defines (`bg-card`, `text-muted-foreground`, ...). No schema carries a style.
 */
import { CHAT_PAGES, type ChatPageName } from "@gateweave/agents-model/chat-parts";
import {
	array,
	check,
	gtValue,
	integer,
	matching,
	maxLength,
	maxValue,
	minLength,
	minValue,
	number,
	picklist,
	pipe,
	strictObject,
	string,
	union,
	unknown,
} from "@gateweave/agents-model/schema";
import type { ReactElement } from "react";
import { type GenericSchema, optional, safeParse } from "valibot";
import { Bars } from "./patterns/bars";
import { Choices } from "./patterns/choices";
import { Confirmation, RECEIPT_STATES } from "./patterns/confirmation";
import { Figures } from "./patterns/figures";
import { Message } from "./patterns/message";
import { Plan } from "./patterns/plan";
import { STEP_STATUSES } from "./patterns/status";
import { Table } from "./patterns/table";
import { Task } from "./patterns/task";
import { CHECK_STATUSES, TestResults } from "./patterns/test-results";
import { Tool } from "./patterns/tool";

const text = (max: number) => pipe(string(), minLength(1), maxLength(max));
const status = picklist(STEP_STATUSES);
// A choice becomes the person's own words, so nothing in it may be invisible or reorder the rest.
// The same holds for what a button says.
const line = (max: number) =>
	pipe(string(), matching(/^[^\p{C}\p{Zl}\p{Zp}]+$/u), matching(/\S/), maxLength(max));
const visible = line(300);

/** A button a model may ask for. The targets are a closed list: no address and no function name. */
export interface ActionProps {
	label: string;
	description: string;
	target: { type: "start_chat"; agent: string } | { type: "open_page"; page: ChatPageName };
}

/** What a screen gives a part to work with. A part has no other way to do anything. */
export interface PartContext {
	/** Takes the text of a choice. It must leave sending it to the person. */
	onChoose?: (text: string) => void;
	/**
	 * Draws the button of an action, which must ask the person before it does anything. Null when
	 * the screen cannot vouch for the target. Without it an action is not drawn.
	 */
	action?: (props: ActionProps) => ReactElement | null;
}

export const CATALOG = {
	Tool: {
		schema: strictObject({
			server: text(120),
			tool: text(120),
			status,
			meta: optional(text(200)),
		}),
		render: (props) => <Tool {...props} />,
	},
	Plan: {
		schema: strictObject({
			title: text(200),
			steps: pipe(array(strictObject({ label: text(300), status })), minLength(1), maxLength(30)),
		}),
		render: (props) => <Plan {...props} />,
	},
	Task: {
		schema: strictObject({ title: text(200), items: pipe(array(text(300)), maxLength(50)) }),
		render: (props) => <Task {...props} />,
	},
	TestResults: {
		schema: strictObject({
			head: pipe(string(), matching(/^[0-9a-f]{40}$/)),
			checks: pipe(
				array(strictObject({ name: text(120), status: picklist(CHECK_STATUSES) })),
				minLength(1),
				maxLength(50),
			),
		}),
		render: (props) => <TestResults {...props} />,
	},
	Confirmation: {
		schema: strictObject({
			action: text(200),
			digest: pipe(string(), matching(/^[0-9a-f]{64}$/)),
			executor: text(120),
			expiresAt: pipe(integer(), gtValue(0)),
			state: picklist(RECEIPT_STATES),
		}),
		// A model's receipt is only what the model claims: it is never drawn as a verified approval.
		render: (props) => <Confirmation {...props} verified={false} />,
	},
	Message: {
		schema: strictObject({ from: picklist(["user", "assistant"]), text: text(20_000) }),
		render: (props) => <Message {...props} />,
	},
	Figures: {
		schema: strictObject({
			title: optional(text(200)),
			figures: pipe(
				array(strictObject({ label: text(80), value: text(40), note: optional(text(120)) })),
				minLength(1),
				maxLength(8),
			),
		}),
		render: (props) => <Figures {...props} />,
	},
	Table: {
		schema: pipe(
			strictObject({
				title: optional(text(200)),
				columns: pipe(array(text(60)), minLength(1), maxLength(6)),
				rows: pipe(
					array(pipe(array(pipe(string(), maxLength(200))), maxLength(6))),
					minLength(1),
					maxLength(30),
				),
			}),
			check(
				({ columns, rows }) => rows.every((row) => row.length === columns.length),
				"Every row needs one cell for each column",
			),
		),
		render: (props) => <Table {...props} />,
	},
	Bars: {
		schema: strictObject({
			title: optional(text(200)),
			bars: pipe(
				array(
					strictObject({
						label: text(80),
						value: pipe(number(), minValue(0), maxValue(Number.MAX_SAFE_INTEGER)),
					}),
				),
				minLength(1),
				maxLength(12),
			),
		}),
		render: (props) => <Bars {...props} />,
	},
	Choices: {
		schema: strictObject({
			title: optional(text(200)),
			options: pipe(array(visible), minLength(1), maxLength(5)),
		}),
		render: (props, { onChoose }: PartContext) => <Choices {...props} onChoose={onChoose} />,
	},
	Action: {
		schema: strictObject({
			label: line(80),
			description: line(200),
			target: union([
				strictObject({ type: picklist(["start_chat"]), agent: line(200) }),
				strictObject({ type: picklist(["open_page"]), page: picklist(CHAT_PAGES) }),
			]),
		}),
		render: (props, { action }: PartContext) => action?.(props) ?? null,
	},
} satisfies {
	[name: string]: {
		// biome-ignore lint/suspicious/noExplicitAny: each entry pairs its own schema with its renderer
		schema: GenericSchema<any, any>;
		// biome-ignore lint/suspicious/noExplicitAny: as above
		render: (props: any, context: PartContext) => ReactElement | null;
	};
};

export type CatalogName = keyof typeof CATALOG;
export const CATALOG_NAMES = Object.keys(CATALOG) as CatalogName[];

/**
 * What a chat reply may draw. The others would pass there for what they only imitate: a tool call
 * the agent made, checks that ran, an approval, or someone else's message.
 */
export const CHAT_CATALOG_NAMES: readonly CatalogName[] = [
	"Plan",
	"Task",
	"Figures",
	"Table",
	"Bars",
	"Choices",
	"Action",
];

/** A call as the model sent it, checked: either a component to draw or the text to show instead. */
export type CheckedCall = { ok: true; element: ReactElement } | { ok: false; text: string };

const callShape = strictObject({ component: string(), props: unknown() });

function isCatalogName(name: string): name is CatalogName {
	return Object.hasOwn(CATALOG, name);
}

/** Checks one call against the catalog. Never throws: what does not pass becomes text. */
export function checkCall(
	call: unknown,
	{ names = CATALOG_NAMES, ...context }: PartContext & { names?: readonly CatalogName[] } = {},
): CheckedCall {
	const shape = safeParse(callShape, call);
	if (
		!shape.success ||
		!isCatalogName(shape.output.component) ||
		!names.includes(shape.output.component)
	) {
		return { ok: false, text: asText(call) };
	}
	const entry = CATALOG[shape.output.component];
	const props = safeParse(entry.schema, shape.output.props);
	if (!props.success) return { ok: false, text: asText(call) };
	// biome-ignore lint/suspicious/noExplicitAny: the props were parsed by this entry's own schema
	const element = entry.render(props.output as any, context);
	return element ? { ok: true, element } : { ok: false, text: asText(call) };
}

function asText(value: unknown): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

/** Draws a model's call from the catalog, or shows it as plain text when it is not one. */
export function RenderCall({ call }: { call: unknown }) {
	const checked = checkCall(call);
	if (checked.ok) return checked.element;
	return (
		<pre data-catalog="refused" className="whitespace-pre-wrap break-words text-sm">
			{checked.text}
		</pre>
	);
}
