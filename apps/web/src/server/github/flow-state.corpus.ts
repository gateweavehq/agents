/**
 * What a signed connect flow's state might hold once read back. What zod kept of each, or that it
 * refused it, was recorded on the parent of the commit that moved this reader to Valibot (AGT-391)
 * in flow-state.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const state = { step: "install", workspaceId: "w1", userId: "u1", expiresAt: 1_800_000_000_000 };

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, { extra: 1, ...good }, ...OTHER);
	return out;
}

const TEXT: readonly unknown[] = ["", "x", 5, null, undefined, {}];

export const FLOW_STATES: readonly unknown[] = cases(state, {
	step: ["install", "verify", "Install", "done", "", null, undefined],
	workspaceId: TEXT,
	userId: TEXT,
	installationId: ["123", "", undefined, null, 123],
	expiresAt: [
		0,
		-1,
		1.5,
		Number.MAX_VALUE,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		"1",
		null,
		undefined,
	],
});
