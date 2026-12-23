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
import type { ReactElement } from "react";
import { z } from "zod";
import { Confirmation, RECEIPT_STATES } from "./patterns/confirmation";
import { Message } from "./patterns/message";
import { Plan } from "./patterns/plan";
import { STEP_STATUSES } from "./patterns/status";
import { Task } from "./patterns/task";
import { CHECK_STATUSES, TestResults } from "./patterns/test-results";
import { Tool } from "./patterns/tool";

const text = (max: number) => z.string().min(1).max(max);
const status = z.enum(STEP_STATUSES);

export const CATALOG = {
	Tool: {
		schema: z.strictObject({
			server: text(120),
			tool: text(120),
			status,
			meta: text(200).optional(),
		}),
		render: (props) => <Tool {...props} />,
	},
	Plan: {
		schema: z.strictObject({
			title: text(200),
			steps: z
				.array(z.strictObject({ label: text(300), status }))
				.min(1)
				.max(30),
		}),
		render: (props) => <Plan {...props} />,
	},
	Task: {
		schema: z.strictObject({ title: text(200), items: z.array(text(300)).max(50) }),
		render: (props) => <Task {...props} />,
	},
	TestResults: {
		schema: z.strictObject({
			head: z.string().regex(/^[0-9a-f]{40}$/),
			checks: z
				.array(z.strictObject({ name: text(120), status: z.enum(CHECK_STATUSES) }))
				.min(1)
				.max(50),
		}),
		render: (props) => <TestResults {...props} />,
	},
	Confirmation: {
		schema: z.strictObject({
			action: text(200),
			digest: z.string().regex(/^[0-9a-f]{64}$/),
			executor: text(120),
			expiresAt: z.number().int().positive(),
			state: z.enum(RECEIPT_STATES),
		}),
		// A model's receipt is only what the model claims: it is never drawn as a verified approval.
		render: (props) => <Confirmation {...props} verified={false} />,
	},
	Message: {
		schema: z.strictObject({ from: z.enum(["user", "assistant"]), text: text(20_000) }),
		render: (props) => <Message {...props} />,
	},
} satisfies {
	// biome-ignore lint/suspicious/noExplicitAny: each entry pairs its own schema with its renderer
	[name: string]: { schema: z.ZodType<any>; render: (props: any) => ReactElement };
};

export type CatalogName = keyof typeof CATALOG;
export const CATALOG_NAMES = Object.keys(CATALOG) as CatalogName[];

/** A call as the model sent it, checked: either a component to draw or the text to show instead. */
export type CheckedCall = { ok: true; element: ReactElement } | { ok: false; text: string };

const callShape = z.strictObject({ component: z.string(), props: z.unknown() });

function isCatalogName(name: string): name is CatalogName {
	return Object.hasOwn(CATALOG, name);
}

/** Checks one call against the catalog. Never throws: what does not pass becomes text. */
export function checkCall(call: unknown): CheckedCall {
	const shape = callShape.safeParse(call);
	if (!shape.success || !isCatalogName(shape.data.component)) {
		return { ok: false, text: asText(call) };
	}
	const entry = CATALOG[shape.data.component];
	const props = entry.schema.safeParse(shape.data.props);
	if (!props.success) return { ok: false, text: asText(call) };
	// biome-ignore lint/suspicious/noExplicitAny: the props were parsed by this entry's own schema
	return { ok: true, element: entry.render(props.data as any) };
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
