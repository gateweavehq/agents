/** A step's request with what came before filled in, each value made safe where it lands. */
import { type FlowContext, type FlowStep, fillFlowText } from "@gateweave/agents-model";

type HttpStep = Extract<FlowStep, { kind: "http" }>;

const inJson = (value: string) => JSON.stringify(value).slice(1, -1);
const inHeader = (value: string) => value.replace(/[\r\n\0]+/g, " ");

export function renderRequest(step: HttpStep, context: FlowContext) {
	const json = /^\s*[[{]/.test(step.body ?? "");
	return {
		method: step.method,
		url: fillFlowText(step.url, context, encodeURIComponent),
		/** A secret stays the name it is; its value is added only as the request is sent. */
		headers: step.headers.map(({ name, value }) => ({
			name,
			value: typeof value === "string" ? fillFlowText(value, context, inHeader) : value,
		})),
		body:
			step.body === undefined
				? undefined
				: fillFlowText(step.body, context, json ? inJson : undefined),
		timeoutSeconds: step.timeoutSeconds,
	};
}

/**
 * What an approval is about: its message, and each step it lets happen up to the next approval,
 * with the data known now. A path to a result not made yet stays written as it is.
 */
export function approvalAction(steps: FlowStep[], at: number, context: FlowContext): string {
	const step = steps[at];
	if (step?.kind !== "approval") throw new Error("Not an approval");
	const known = (text: string) =>
		text.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (written, path: string) => {
			const named = /^steps\.([^.]+)/.exec(path)?.[1];
			return named !== undefined && !Object.hasOwn(context.steps, named)
				? written
				: fillFlowText(written, context);
		});
	const then: unknown[] = [];
	for (const next of steps.slice(at + 1)) {
		if (next.kind === "approval") break;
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
