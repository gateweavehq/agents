/**
 * Walks the steps of a run's version, one after another. Each thing that must happen once is a
 * durable step, which after a restart gives back what it gave before. What the walk keeps and
 * what its steps return holds no secret.
 */
import {
	type FlowContext,
	type FlowRunDetail,
	type FlowStep,
	fillFlowText,
	flowConditionHolds,
} from "@gateweave/agents-model";
import type { RegistryDO } from "@gateweave/agents-registry";
import type { TrackCallResult, TrackWriteTool } from "@gateweave/agents-runtime";
import { FlowRequestRefused, type Network, sendFlowRequest } from "./http";
import { approvalAction, renderRequest } from "./render";

type Maybe<T> = T | Promise<T>;

/** The registry calls the walk makes. */
export type FlowRegistry = {
	[K in
		| "getFlowRun"
		| "beginFlowStep"
		| "endFlowStep"
		| "endFlowRun"
		| "requestFlowApproval"
		| "closeFlowApproval"
		| "flowSecret"
		| "flowServer"]: (
		...args: Parameters<RegistryDO[K]>
	) => Maybe<Awaited<ReturnType<RegistryDO[K]>>>;
};

/** One writing tool of a Track server (`callTrackTool`). */
export type Track = (
	server: NonNullable<Awaited<ReturnType<RegistryDO["flowServer"]>>>,
	tool: TrackWriteTool,
	args: Record<string, string>,
) => Promise<TrackCallResult>;

export interface DurableStep {
	do<T extends Rpc.Serializable<T>>(
		name: string,
		config: { retries: { limit: number; delay: number }; timeout: number },
		run: () => Promise<T>,
	): Promise<T>;
	sleep(name: string, ms: number): Promise<void>;
	waitForEvent(name: string, options: { type: string; timeout: number }): Promise<unknown>;
}

/** The event that wakes a run for its approval. The answer itself is read from the registry. */
export const approvalEvent = (stepId: string) => `approval-${stepId}`;

const RECORD = { retries: { limit: 5, delay: 5000 }, timeout: 60_000 };
/** A read may be asked again. */
const READ = { retries: { limit: 3, delay: 10_000 }, timeout: 120_000 };
/** A send is not tried again on its own: nobody knows whether the first one arrived. */
const SEND = { retries: { limit: 0, delay: 0 }, timeout: 120_000 };

/** A call that carries a stable key, which Track takes once however often it arrives. */
const KEYED = { retries: { limit: 3, delay: 10_000 }, timeout: 120_000 };

/** A step that ends the run, as failed or as meant. */
class Ended extends Error {
	constructor(
		readonly state: "failed" | "stopped",
		message: string,
		readonly result?: string,
	) {
		super(message);
	}
}

export async function walkFlow(
	runId: string,
	step: DurableStep,
	registry: FlowRegistry,
	network?: Network,
	track?: Track,
): Promise<void> {
	const run = await step.do("read the run", RECORD, async () => {
		const found: FlowRunDetail | null = await registry.getFlowRun(runId);
		return found && { input: found.input, definition: JSON.stringify(found.definition) };
	});
	if (!run) return;
	const { steps } = JSON.parse(run.definition) as FlowRunDetail["definition"];
	const context: FlowContext = { input: JSON.parse(run.input), steps: {} };
	const end = (name: string, state: "succeeded" | "failed" | "stopped") =>
		step.do(name, RECORD, async () => {
			await registry.endFlowRun(runId, state);
			return true;
		});

	for (const [index, current] of steps.entries()) {
		const { id } = current;
		const begun = await step.do(`begin ${id}`, RECORD, async () =>
			registry.beginFlowStep(runId, id),
		);
		if (!begun) return;
		let result: string;
		try {
			result = await perform(current, index);
		} catch (error) {
			const ended = error instanceof Ended ? error : undefined;
			const state = ended?.state ?? "failed";
			const message = error instanceof Error ? error.message : "It failed";
			await step.do(`record ${id}`, RECORD, async () => {
				await registry.endFlowStep(runId, id, {
					state,
					result: ended?.result,
					error: message,
				});
				return true;
			});
			await end("end the run", state);
			return;
		}
		context.steps[id] = JSON.parse(result);
		await step.do(`record ${id}`, RECORD, async () => {
			await registry.endFlowStep(runId, id, { state: "succeeded", result });
			return true;
		});
	}
	await end("end the run", "succeeded");

	async function perform(current: FlowStep, index: number): Promise<string> {
		switch (current.kind) {
			case "wait":
				await step.sleep(`wait ${current.id}`, current.seconds * 1000);
				return "{}";
			case "condition":
				if (flowConditionHolds(current, context)) return '{"holds":true}';
				throw new Ended("stopped", "The condition did not hold", '{"holds":false}');
			case "approval":
				return approval(current, index);
			case "http":
				return request(current);
			case "create_issue":
				return createIssue(current);
			case "update_issue":
				return updateIssue(current);
			default:
				throw new Ended("failed", `This server does not run ${current.kind} steps yet`);
		}
	}

	async function createIssue(current: Extract<FlowStep, { kind: "create_issue" }>) {
		const title = fillFlowText(current.title, context).trim().slice(0, 512);
		const description = fillFlowText(current.description, context);
		const written = await tracked(`create ${current.id}`, KEYED, current.serverId, "create_issue", {
			team: current.team,
			title,
			description,
			idempotencyKey: `flow-${runId}-${current.id}`,
		});
		return JSON.stringify(written);
	}

	async function updateIssue(current: Extract<FlowStep, { kind: "update_issue" }>) {
		const key = fillFlowText(current.issue, context).trim();
		let written: Record<string, unknown> = { key };
		if (current.status) {
			written = await tracked(`update ${current.id}`, SEND, current.serverId, "update_issue", {
				key,
				status: current.status,
			});
		}
		if (current.comment) {
			await tracked(`comment ${current.id}`, KEYED, current.serverId, "add_comment", {
				key,
				body: fillFlowText(current.comment, context),
				idempotencyKey: `flow-${runId}-${current.id}`,
			});
		}
		return JSON.stringify(written);
	}

	/** One Track call as a durable step. Its record holds the issue's key and address alone. */
	async function tracked(
		name: string,
		config: typeof SEND,
		serverId: string,
		tool: TrackWriteTool,
		args: Record<string, string>,
	): Promise<Record<string, unknown>> {
		const outcome = await step.do(name, config, async () => {
			const server = await registry.flowServer(serverId);
			if (!server || !track) return { refused: "There is no such Track server" };
			let answer: TrackCallResult;
			try {
				answer = await track(server, tool, args);
			} catch {
				// The error of a request can carry the key it was sent with.
				throw new Error("Track could not be reached");
			}
			if ("refused" in answer) return { refused: answer.refused };
			const { key = args.key, url, proposed } = answer.result;
			return { written: JSON.stringify({ key, url, ...(proposed ? { proposed: true } : {}) }) };
		});
		if ("refused" in outcome) throw new Ended("failed", outcome.refused ?? "Track refused it");
		return JSON.parse(outcome.written) as Record<string, unknown>;
	}

	async function approval(current: Extract<FlowStep, { kind: "approval" }>, index: number) {
		const { id } = current;
		const action = approvalAction(steps, index, context);
		const asked = await step.do(`ask ${id}`, RECORD, async () => {
			const found = await registry.requestFlowApproval(runId, id, action);
			return found && { state: found.state, expiresAt: found.expiresAt };
		});
		if (!asked) throw new Ended("failed", "The approval could not be asked for");
		if (asked.state === "pending") {
			try {
				await step.waitForEvent(`wait for ${id}`, {
					type: approvalEvent(id),
					timeout: current.expiresSeconds * 1000,
				});
			} catch {
				// No event in time. An answer recorded in time still counts, read below.
			}
		}
		const answer = await step.do(`read the answer to ${id}`, RECORD, async () => {
			const found = await registry.closeFlowApproval(runId, id);
			return { state: found?.state ?? "expired", by: found?.decidedBy ?? null };
		});
		if (answer.state === "rejected") throw new Ended("stopped", "It was rejected");
		if (answer.state !== "approved") throw new Ended("stopped", "Nobody answered in time");
		return JSON.stringify({ approved: true, by: answer.by });
	}

	async function request(current: Extract<FlowStep, { kind: "http" }>) {
		const rendered = renderRequest(current, context);
		const read = rendered.method === "GET";
		const outcome = await step.do(`send ${current.id}`, read ? READ : SEND, async () => {
			const secrets: string[] = [];
			const headers: [string, string][] = [];
			const origin = new URL(rendered.url).origin;
			for (const { name, value } of rendered.headers) {
				if (typeof value === "string") {
					headers.push([name, value]);
					continue;
				}
				const opened = await registry.flowSecret(value.secret, origin);
				if ("status" in opened) return { failed: opened.message };
				secrets.push(opened.value);
				headers.push([name, opened.value]);
			}
			// The same for every attempt at this step of this run, so a receiver can tell a repeat.
			if (!read) headers.push(["Idempotency-Key", `flow-${runId}-${current.id}`]);
			try {
				const answer = await sendFlowRequest({ ...rendered, headers }, network);
				// A GET is worth asking again when the server says it could not answer.
				if (read && answer.status >= 500) throw new Error(`It answered ${answer.status}`);
				let body = answer.body;
				// An answer may repeat what it was sent.
				for (const secret of secrets) if (secret) body = body.replaceAll(secret, "[secret]");
				return { result: JSON.stringify({ status: answer.status, body }) };
			} catch (error) {
				if (error instanceof FlowRequestRefused) return { failed: error.message };
				// The error of a request can carry the value of a header it would not take.
				if (secrets.length > 0) throw new Error("The request failed");
				throw error;
			}
		});
		if ("failed" in outcome) throw new Ended("failed", outcome.failed ?? "The request failed");
		const { status } = JSON.parse(outcome.result) as { status: number };
		if (status >= 300) throw new Ended("failed", `It answered ${status}`, outcome.result);
		return outcome.result;
	}
}
