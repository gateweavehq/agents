/** A step's request with what came before filled in, each value made safe where it lands. */
import { type FlowContext, type FlowStep, fillFlowText } from "@gateweave/agents-model";

type HttpStep = Extract<FlowStep, { kind: "http" }>;

const inJson = (value: string) => JSON.stringify(value).slice(1, -1);
const inHeader = (value: string) => value.replace(/[\r\n\0]+/g, " ");

type Fill = (text: string, encode?: (value: string) => string) => string;

/** The parts of a request that are filled in, each by the rule of its place. */
function filledParts(step: HttpStep, fill: Fill) {
	const json = /^\s*[[{]/.test(step.body ?? "");
	return {
		url: fill(step.url, encodeURIComponent),
		/** A secret stays the name it is; its value is added only as the request is sent. */
		headers: step.headers.map(({ name, value }) => ({
			name,
			value: typeof value === "string" ? fill(value, inHeader) : value,
		})),
		body: step.body === undefined ? undefined : fill(step.body, json ? inJson : undefined),
	};
}

export function renderRequest(step: HttpStep, context: FlowContext) {
	return {
		method: step.method,
		...filledParts(step, (text, encode) => fillFlowText(text, context, encode)),
		timeoutSeconds: step.timeoutSeconds,
	};
}

/**
 * What an approval is about: its message, and each step it lets happen up to the next approval,
 * with the data known now, a request as it will be sent. A path to a result not made yet stays
 * written as it is.
 */
export function approvalAction(steps: FlowStep[], at: number, context: FlowContext): string {
	const step = steps[at];
	if (step?.kind !== "approval") throw new Error("Not an approval");
	const known: Fill = (text, encode) =>
		text.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (written, path: string) => {
			const named = /^steps\.([^.]+)/.exec(path)?.[1];
			return named !== undefined && !Object.hasOwn(context.steps, named)
				? written
				: fillFlowText(written, context, encode);
		});
	const then: unknown[] = [];
	for (const next of steps.slice(at + 1)) {
		if (next.kind === "approval") break;
		if (next.kind === "http") {
			then.push({ ...next, ...filledParts(next, known) });
			continue;
		}
		then.push(
			Object.fromEntries(
				Object.entries(next).map(([key, value]) => [
					key,
					typeof value === "string" ? known(value) : value,
				]),
			),
		);
	}
	return JSON.stringify({ message: known(step.message), then });
}
