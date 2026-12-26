/**
 * The edge a nested turn comes through, as the turn that takes it asks for it. What zod made of
 * each (its problems, or the value kept) was recorded on the parent of the commit that added this
 * file (AGT-391) in turn-via.cases.json, in this order.
 */
import { TEAM_EDGE_KINDS } from "../src/vocabulary";
import { sized } from "./runs.corpus";

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];

const edge = () => ({
	parentRunId: "run-1",
	parentSpanId: "span-1",
	kind: "delegate",
	team: "team-1",
	to: "agent-1",
});

export function turnVias(): unknown[] {
	const out: unknown[] = [edge()];
	const pools: Record<string, readonly unknown[]> = {
		parentRunId: sized(64),
		parentSpanId: sized(64),
		kind: [...TEAM_EDGE_KINDS, "Delegate", "lead", "", ...OTHER],
		team: sized(64),
		to: sized(64),
	};
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...edge(), [key]: item });
	}
	for (const key of Object.keys(edge())) {
		const value: Record<string, unknown> = edge();
		delete value[key];
		out.push(value);
	}
	out.push({ parentRunId: "", parentSpanId: "", kind: "x", team: "", to: "" });
	out.push({ ...edge(), extra: "kept out" }, ...OTHER);
	return out;
}
