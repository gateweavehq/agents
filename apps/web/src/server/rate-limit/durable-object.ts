import { DurableObject } from "cloudflare:workers";
import { type Allowance, type Decision, type Rule, refilledAt, take } from "./gcra";
import { spendFrom } from "./ledger";

const ALLOWANCE = "allowance";
const LEDGER = "ledger";

/**
 * Counts one client's requests, or one recipient's emails, across every isolate and location.
 * Each key gets its own instance, which Cloudflare places near whoever used it first. `consume`
 * never awaits, so concurrent requests are decided one at a time.
 */
export class RateLimiter extends DurableObject {
	consume(rules: Rule[], pinned?: number): Decision {
		const now = pinned ?? Date.now();
		const { kv } = this.ctx.storage;
		const { decision, allowance } = take(kv.get<Allowance>(ALLOWANCE) ?? {}, rules, now);
		if (decision.allowed) {
			kv.put(ALLOWANCE, allowance);
			// A pinned clock is the tests' and can stand still or run behind the wall clock, so
			// no alarm may be set from it: the alarm compares with Date.now() and would wipe an
			// allowance the pinned clock still counts on.
			if (pinned === undefined) void this.ctx.storage.setAlarm(refilledAt(allowance));
		}
		return decision;
	}

	/**
	 * Adds `cost` to a ledger that holds at most `max` until `resetAt`, whole or not at all: a
	 * budget for a fixed period, such as a UTC day, which a continuously refilling allowance cannot
	 * keep. Its key names the period, so the next one starts empty; the alarm forgets this one.
	 */
	spend(max: number, cost: number, resetAt: number, pinned?: number): Decision {
		const { kv } = this.ctx.storage;
		const { decision, used } = spendFrom(
			kv.get<number>(LEDGER) ?? 0,
			max,
			cost,
			resetAt,
			pinned ?? Date.now(),
		);
		if (!decision.allowed) return decision;
		kv.put(LEDGER, used);
		// As in consume: a pinned clock is the tests', and no alarm is set from it.
		if (pinned === undefined) void this.ctx.storage.setAlarm(resetAt);
		return decision;
	}

	/** Once the allowance is whole again, it is the same as none, so nothing is kept. */
	override async alarm(): Promise<void> {
		const refilled = refilledAt(this.ctx.storage.kv.get<Allowance>(ALLOWANCE) ?? {});
		if (refilled > Date.now()) await this.ctx.storage.setAlarm(refilled);
		else await this.ctx.storage.deleteAll();
	}
}
