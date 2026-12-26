/**
 * What OpenCode's server might answer and send as events. What zod kept of each, and in what key
 * order, was recorded on the parent of the commit that moved these readers to Valibot (AGT-391) in
 * opencode-server-events.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const TEXT: readonly unknown[] = ["", "x", 5, null, undefined, {}];

/** The good value, each pool item at its key, each key left out, a key not named, other values. */
function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	for (const key of Object.keys(good)) {
		const { [key]: _, ...rest } = good;
		out.push(rest);
	}
	out.push({ ...good, extra: 1 }, ...OTHER, "x", [good]);
	return out;
}

const part = {
	id: "p",
	sessionID: "s",
	type: "tool",
	time: { start: 1, end: 2 },
	state: { status: "completed", output: "ok" },
	tool: "read",
};

export const OPENCODE_SERVER_INPUTS = {
	createdSession: cases({ id: "ses_1", title: "t", time: { created: 1 } }, { id: TEXT }),
	serverFailure: cases(
		{ name: "BadRequest", data: { message: "no", kind: "x" } },
		{
			name: TEXT,
			data: [
				undefined,
				null,
				{},
				{ message: "" },
				{ message: 5 },
				{ message: undefined, deep: [1] },
				"x",
				[],
			],
		},
	),
	partEvent: cases(
		{ type: "message.part.updated", properties: { part, delta: "d" } },
		{
			type: ["message.part.updated", "message.updated"],
			properties: [
				{ part: { ...part, time: undefined } },
				{ part: { ...part, time: null } },
				{ part: { ...part, time: {} } },
				{ part: { ...part, time: { end: Number.NaN } } },
				{ part: { ...part, time: { end: Number.POSITIVE_INFINITY } } },
				{ part: { ...part, time: { end: "2" } } },
				{ part: { ...part, time: { end: undefined, start: 1 } } },
				{ part: { ...part, state: undefined } },
				{ part: { ...part, state: null } },
				{ part: { ...part, state: {} } },
				{ part: { ...part, state: { status: 5 } } },
				{ part: { ...part, state: { status: "running", input: { a: 1 } } } },
				{ part: { ...part, id: 5 } },
				{ part: { ...part, sessionID: null } },
				{ part: { ...part, type: undefined } },
				{ part: { id: "p", sessionID: "s", type: "text" } },
				{ part: null },
				{},
				null,
			],
		},
	),
	sessionError: cases(
		{
			type: "session.error",
			properties: { sessionID: "s", error: { name: "MessageAbortedError", data: {} } },
		},
		{
			type: ["session.error", "session.idle"],
			properties: [
				{},
				{ sessionID: 5 },
				{ sessionID: null },
				{ error: null },
				{ error: {} },
				{ error: { name: 5 } },
				{ error: { name: undefined, data: { message: "m" } } },
				{ error: "x" },
				{ sessionID: "s", extra: 1 },
				null,
			],
		},
	),
	sessionStatus: cases(
		{
			type: "session.status",
			properties: { sessionID: "s", status: { type: "idle", attempt: 1 } },
		},
		{
			type: ["session.status", "session.idle"],
			properties: [
				{ sessionID: "s", status: { type: "busy" } },
				{ sessionID: "s", status: { type: 5 } },
				{ sessionID: "s", status: {} },
				{ sessionID: "s", status: null },
				{ sessionID: 5, status: { type: "idle" } },
				{ status: { type: "idle" } },
				null,
			],
		},
	),
	sessionCreated: cases(
		{
			type: "session.created",
			properties: { info: { id: "ses_2", parentID: "ses_1", title: "t" } },
		},
		{
			type: ["session.created", "session.updated"],
			properties: [
				{ info: { id: "ses_2" } },
				{ info: { id: "ses_2", parentID: undefined } },
				{ info: { id: "ses_2", parentID: null } },
				{ info: { id: "ses_2", parentID: 5 } },
				{ info: { id: 5 } },
				{ info: null },
				{},
				null,
			],
		},
	),
	permissionAsked: cases(
		{ type: "permission.asked", properties: { id: "per_1", sessionID: "s", type: "bash" } },
		{
			type: ["permission.asked", "permission.updated"],
			properties: [
				{ id: "per_1" },
				{ sessionID: "s" },
				{ id: 5, sessionID: "s" },
				{ id: "p", sessionID: null },
				null,
			],
		},
	),
} satisfies Record<string, readonly unknown[]>;

export type OpenCodeServerInput = keyof typeof OPENCODE_SERVER_INPUTS;
