import type { Decision } from "./gcra";

/**
 * A budget for a fixed period, such as a UTC day: `used` of `max` until `resetAt`. A spend is
 * taken whole or not at all, and a refusal says how many seconds remain until the period ends.
 * Unlike an allowance that refills as time passes, nothing comes back before `resetAt`.
 */
export function spendFrom(
	used: number,
	max: number,
	cost: number,
	resetAt: number,
	now: number,
): { decision: Decision; used: number } {
	if (now >= resetAt || used + cost > max) {
		const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1000));
		return { decision: { allowed: false, retryAfter }, used };
	}
	return { decision: { allowed: true, retryAfter: null }, used: used + cost };
}

/** Ledgers kept in memory, by key, with the same rules: for tests. */
export class LocalLedger {
	readonly #used = new Map<string, number>();

	spend(key: string, max: number, cost: number, resetAt: number, now: number): Decision {
		const { decision, used } = spendFrom(this.#used.get(key) ?? 0, max, cost, resetAt, now);
		this.#used.set(key, used);
		return decision;
	}
}
