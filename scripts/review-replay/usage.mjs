// What the replay's model calls cost: tokens, money and time, per call and summed per row and run.
// Nothing here guesses a figure. A field the command line did not report stays null, and a sum
// over calls is null as soon as one call lacks it, so a total never covers only some of the calls.
// Claude Code's cost is its own estimate at list price: a subscription login is not billed per call.

/** A count the command line reported, or null. */
const count = (value) => (Number.isFinite(value) && value >= 0 ? value : null);

const FIELDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "costUsd"];

const unreported = () => Object.fromEntries(FIELDS.map((field) => [field, null]));

/**
 * The reply and the usage of `claude -p --output-format json`. Output that is not that object, from
 * a command line that ignored the flag, is the reply itself, with nothing reported. A result that
 * says it is an error is refused with its subtype only: its text could carry the prompt.
 */
export function readClaudeReply(stdout) {
	let message;
	try {
		message = JSON.parse(stdout);
	} catch {
		return { text: stdout, usage: unreported() };
	}
	if (message?.type === "result" && message.is_error === true) {
		throw new Error(`claude ended with an error result (${String(message.subtype).slice(0, 60)})`);
	}
	if (message?.type !== "result" || typeof message.result !== "string") {
		return { text: stdout, usage: unreported() };
	}
	const used = message.usage ?? {};
	return {
		text: message.result,
		usage: {
			inputTokens: count(used.input_tokens),
			outputTokens: count(used.output_tokens),
			cacheReadTokens: count(used.cache_read_input_tokens),
			cacheWriteTokens: count(used.cache_creation_input_tokens),
			costUsd: count(message.total_cost_usd),
		},
	};
}

/**
 * The usage in the JSON events of `codex exec --json`: the sum over its `turn.completed` events.
 * Codex counts cached input inside its input, and reports no cost.
 */
export function readCodexUsage(stdout) {
	let turns = 0;
	const sum = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
	let complete = true;
	for (const line of stdout.split("\n")) {
		let event;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (event?.type !== "turn.completed") continue;
		turns += 1;
		const used = event.usage ?? {};
		const figures = {
			inputTokens: count(used.input_tokens),
			outputTokens: count(used.output_tokens),
			cacheReadTokens: count(used.cached_input_tokens),
		};
		for (const [field, value] of Object.entries(figures)) {
			if (value === null) complete = false;
			else sum[field] += value;
		}
	}
	if (turns === 0 || !complete) return unreported();
	return { ...sum, cacheWriteTokens: null, costUsd: null };
}

/** The usage of no call yet: a meter that calls are added to. */
export function emptyMeter() {
	return { calls: 0, ms: 0, ...Object.fromEntries(FIELDS.map((field) => [field, 0])) };
}

/** A meter with one more call in it. */
export function addCall(meter, call) {
	const next = { ...meter, calls: meter.calls + 1, ms: meter.ms + (count(call.ms) ?? 0) };
	for (const field of FIELDS) {
		const value = count(call[field]);
		next[field] = next[field] === null || value === null ? null : next[field] + value;
	}
	return next;
}

/** Two meters as one, for the totals of a run. A missing meter (no call recorded) adds nothing. */
export function addMeters(a, b) {
	if (!a) return b ?? null;
	if (!b) return a;
	const next = { calls: a.calls + b.calls, ms: a.ms + b.ms };
	for (const field of FIELDS) {
		next[field] = a[field] === null || b[field] === null ? null : a[field] + b[field];
	}
	return next;
}

/** The summed reviewer and judge meters of the rows, and how many rows the reviewer ran on. */
export function runUsage(rows) {
	let reviewer = null;
	let judge = null;
	let reviewed = 0;
	for (const row of rows) {
		if (row?.usage?.reviewer?.calls > 0) reviewed += 1;
		reviewer = addMeters(reviewer, row?.usage?.reviewer ?? null);
		judge = addMeters(judge, row?.usage?.judge ?? null);
	}
	return { reviewer, judge, reviewed };
}

const thousands = (n) => (n >= 10_000 ? `${(n / 1000).toFixed(0)}K` : String(n));

const duration = (ms) => {
	const seconds = Math.round(ms / 1000);
	const h = Math.floor(seconds / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	const s = seconds % 60;
	return h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m${String(s).padStart(2, "0")}s`;
};

/** One line of the summary for a role's meter. */
export function meterLine(role, spec, meter) {
	if (!meter || meter.calls === 0) return `- ${role} (${spec}): not recorded.`;
	const tokens =
		meter.inputTokens === null || meter.outputTokens === null
			? "tokens not reported"
			: `${thousands(meter.inputTokens)} input tokens${meter.cacheReadTokens ? ` (${thousands(meter.cacheReadTokens)} read from cache)` : ""}, ${thousands(meter.outputTokens)} output tokens`;
	const cost =
		meter.costUsd === null
			? "cost not reported"
			: `$${meter.costUsd.toFixed(2)} as the command line reports it, at list price`;
	return `- ${role} (${spec}): ${meter.calls} calls, ${duration(meter.ms)}, ${tokens}, ${cost}.`;
}

/** The summary's figure per reviewed row: what P2 of AGT-377 compares models by. */
export function perRowLine(meter, reviewed) {
	if (!meter || reviewed === 0) return "- Per reviewed row: not recorded.";
	const cost =
		meter.costUsd === null ? "cost not reported" : `$${(meter.costUsd / reviewed).toFixed(3)}`;
	return `- Per reviewed row, the reviewer alone: ${cost} and ${duration(meter.ms / reviewed)} on average, over ${reviewed} rows.`;
}
