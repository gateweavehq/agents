import {
	type AgentSnapshot,
	isKeyedProvider,
	type KeyedProvider,
	MAX_WORKSPACE_SANDBOXES,
	priceOf,
	providerMissing,
	SANDBOX_DAY_USED,
	SANDBOX_MONTH_USED,
	type SandboxSettings,
	sandboxIdleMinutes,
	sandboxLimits,
	WORKERS_AI_DAY_USED,
	WORKERS_AI_NOT_INVITED,
	type WorkersAiSettings,
	workersAiDailyLimit,
	workersAiOffered,
	workersAiOfferTo,
} from "@gateweave/agents-model";
import { modelKeyCap, modelKeyCapsOf, sealedKeyOf } from "./providers";
import {
	keyedProviderCost,
	keyedProviderReserved,
	providerCost,
	providerReserved,
	sandboxesInUse,
	sandboxSeconds,
} from "./runs";
import {
	type MeterMeasurement,
	sandboxMonthResetsOn,
	type UtcMonth,
	utcDay,
	utcMonth,
} from "./sandbox-meter";
import type { Db } from "./state";
import { refused, type TurnRefusal } from "./turn-refusals";

export type BudgetSettings = SandboxSettings & WorkersAiSettings;

/**
 * The provider and sandbox admission policy of one registry. It owns no write path of its own:
 * callers invoke it inside the same synchronous decision that begins a run, so two turns admitted
 * at once cannot both fit the last budget.
 */
export class RegistryBudget {
	readonly #db: Db;
	readonly #env: () => BudgetSettings;
	readonly #workspaceName: string;
	readonly #standInTurns: () => boolean;

	constructor({
		db,
		env,
		workspaceName,
		standInTurns,
	}: {
		db: Db;
		env: () => BudgetSettings;
		workspaceName: string;
		standInTurns: () => boolean;
	}) {
		this.#db = db;
		this.#env = env;
		this.#workspaceName = workspaceName;
		this.#standInTurns = standInTurns;
	}

	/**
	 * The per-turn ceiling the deployment sets (`SANDBOX_TURN_COST`, `SANDBOX_TURN_SECONDS`): cost
	 * in millionths of a dollar and sandbox seconds, null where it sets none. A turn reserves them
	 * as it begins, so two turns admitted at once cannot both fit the last budget.
	 */
	turnReservation(): { costMicros: number | null; seconds: number | null } {
		const { turnCost, turnSeconds } = sandboxLimits(this.#env());
		return {
			costMicros: turnCost === null ? null : Math.round(turnCost * 1_000_000),
			seconds: turnSeconds === null ? null : Math.round(turnSeconds),
		};
	}

	/** Provider and budget checks repeated as a run begins, after another run may have closed. */
	providerAdmissionRefusal(agent: AgentSnapshot): TurnRefusal | null {
		if (this.#standInTurns()) return null;
		return this.providerRefusal(agent);
	}

	/** Why no model of `agent`'s provider can answer here, or null when one can. */
	providerRefusal(agent: AgentSnapshot): TurnRefusal | null {
		const { provider } = agent;
		if (isKeyedProvider(provider)) {
			if (sealedKeyOf(this.#db, provider) === null) {
				return refused(
					`${providerMissing(provider)}, so ${agent.name} cannot answer. An owner or admin can add one in Settings.`,
					"provider",
				);
			}
			return this.#modelKeyCapRefusal(provider, {
				model: agent.model,
				cannot: `${agent.name} cannot answer`,
				choose: "Choose a model with prices in the agent's settings.",
				ceiling: this.turnReservation().costMicros ?? 0,
			});
		}
		if (!workersAiOffered(this.#env())) {
			return refused(
				`${providerMissing(provider)}, so ${agent.name} cannot answer. Whoever runs this server can turn it on; see the README.`,
				"provider",
			);
		}
		// Each registry is named for its workspace (`registryFor` in the app).
		if (workersAiOfferTo(this.#env(), this.#workspaceName) !== "offered") {
			return refused(`${WORKERS_AI_NOT_INVITED}, so ${agent.name} cannot answer.`, "provider");
		}
		const limit = workersAiDailyLimit(this.#env());
		if (limit !== null) {
			const cap = Math.round(limit * 1_000_000);
			const today = utcDay(Date.now());
			const reserved = providerReserved(this.#db, ["workers-ai"], today.start, today.end);
			const ceiling = this.turnReservation().costMicros ?? 0;
			const spent = Math.round(this.workersAiSpentToday() * 1_000_000) + reserved;
			if (spent >= cap || spent + ceiling > cap) {
				return refused(
					`${WORKERS_AI_DAY_USED}, $${limit}, so ${agent.name} cannot answer until the day ends (UTC). Another provider's model, with the workspace's own key, can answer meanwhile.`,
					"budget-limit",
					"The server's Workers AI daily limit for this workspace was reached. Retry when the day resets.",
				);
			}
		}
		// An unpriced model costs null and would never count toward the limit, so it cannot run
		// where a limit applies.
		if (limit !== null && priceOf("workers-ai", agent.model, Date.now()) === null) {
			return refused(
				`${agent.model} has no prices here, so its cost cannot count toward this server's daily Workers AI limit and ${agent.name} cannot answer. Choose a model with prices in the agent's settings.`,
				"provider",
			);
		}
		return null;
	}

	/**
	 * Why the workspace's model-key cap stops a wiki from being started or written further, or
	 * null. A wiki holds no turn's ceiling: each of its steps counts once it is done.
	 */
	wikiCapRefusal(provider: KeyedProvider, model: string): TurnRefusal | null {
		return this.#modelKeyCapRefusal(provider, {
			model,
			cannot: "the wiki cannot be written",
			choose: "Choose a model with prices.",
			ceiling: 0,
		});
	}

	/** Why the workspace's model-key daily or monthly cap refuses what asks, or null. */
	#modelKeyCapRefusal(provider: KeyedProvider, asking: Asking): TurnRefusal | null {
		const row = modelKeyCapsOf(this.#db);
		const now = Date.now();
		const daily = modelKeyCap(row.dailyCap);
		const monthly = modelKeyCap(row.monthlyCap);
		const anyCap = daily !== null || monthly !== null;
		const month = utcMonth(now);
		// A running turn counts at the ceiling it reserved, and the turn asking counts its own:
		// the reservation decides here, in the same write that begins the run.
		// Cost math stays in millionths of a dollar: floats would refuse a turn that fits exactly.
		const { ceiling, cannot, model } = asking;
		if (monthly !== null) {
			const cap = Math.round(monthly * 1_000_000);
			const spent = keyedProviderCost(this.#db, month.start, month.end);
			const reserved = keyedProviderReserved(this.#db, month.start, month.end);
			const short = shortOfCap("monthly", monthly, cannot, { cap, spent, reserved, ceiling });
			if (short) return short;
			if (spent + reserved >= cap || spent + reserved + ceiling > cap) {
				return refused(
					`This workspace has used its model-key monthly cap, $${monthly}, so ${cannot} until the month ends (UTC). It resets on ${sandboxMonthResetsOn(month)}.`,
					"budget-limit",
					"The workspace's model-key monthly cap was reached. Retry when the month resets.",
				);
			}
		}
		if (daily !== null) {
			const cap = Math.round(daily * 1_000_000);
			const today = utcDay(now);
			const spent = keyedProviderCost(this.#db, today.start, today.end);
			const reserved = keyedProviderReserved(this.#db, today.start, today.end);
			const short = shortOfCap("daily", daily, cannot, { cap, spent, reserved, ceiling });
			if (short) return short;
			if (spent + reserved >= cap || spent + reserved + ceiling > cap) {
				const resetsOn = new Date(today.end).toISOString().slice(0, 10);
				return refused(
					`This workspace has used its model-key daily cap, $${daily}, so ${cannot} until the day ends (UTC). It resets on ${resetsOn} at 00:00 UTC.`,
					"budget-limit",
					"The workspace's model-key daily cap was reached. Retry when the day resets.",
				);
			}
		}
		if (anyCap && priceOf(provider, model, now) === null) {
			return refused(
				`${model} has no prices here, so its cost cannot count toward this workspace's model-key cap and ${cannot}. ${asking.choose}`,
				"budget-limit",
				"The model's cost cannot be measured for the workspace's model-key cap.",
			);
		}
		return null;
	}

	/**
	 * Why a turn of `agent` in `conversation` may not have a sandbox now, or null when it may: the
	 * workspace's sandboxes are all in use, or it has used its minutes for the day or month.
	 * Synchronous, so it can decide again in the write that begins the run: a turn awaits as it is
	 * prepared, and others may begin meanwhile.
	 */
	sandboxLimitRefusal(conversation: string, agent: AgentSnapshot): TurnRefusal | null {
		const { dailyMinutes, monthlyMinutes } = sandboxLimits(this.#env());
		const reservedSeconds = this.turnReservation().seconds;
		const now = Date.now();
		const idle = sandboxIdleMinutes(this.#env());
		// The month first: when both are used up, the refusal that names the later reset is the true one.
		if (monthlyMinutes !== null) {
			const month = utcMonth(now);
			const measured = sandboxSeconds(this.#db, month.start, month.end, now, idle);
			// Without a per-turn seconds setting there is nothing to project for the new turn,
			// so the estimate is one merged projection of what is already going: live runs
			// stretched to their own ceilings, the idle tails after them.
			const projected =
				reservedSeconds === null
					? sandboxSeconds(this.#db, month.start, month.end, now, idle, undefined, undefined, true)
					: sandboxSeconds(this.#db, month.start, month.end, now, idle, {
							conversationId: conversation,
							seconds: reservedSeconds,
						});
			if (
				(reservedSeconds === null ? projected : measured) >= monthlyMinutes * 60 ||
				projected > monthlyMinutes * 60
			) {
				return refused(
					`${SANDBOX_MONTH_USED}, ${monthlyMinutes} minutes, so ${agent.name} cannot answer until the month ends (UTC). It resets on ${sandboxMonthResetsOn(month)}.`,
					"budget-limit",
					"The workspace's monthly sandbox time limit was reached. Retry when the month resets.",
				);
			}
		}
		if (dailyMinutes !== null) {
			const today = utcDay(now);
			const measured = sandboxSeconds(this.#db, today.start, today.end, now, idle);
			const projected =
				reservedSeconds === null
					? sandboxSeconds(this.#db, today.start, today.end, now, idle, undefined, undefined, true)
					: sandboxSeconds(this.#db, today.start, today.end, now, idle, {
							conversationId: conversation,
							seconds: reservedSeconds,
						});
			if (
				(reservedSeconds === null ? projected : measured) >= dailyMinutes * 60 ||
				projected > dailyMinutes * 60
			) {
				return refused(
					`${SANDBOX_DAY_USED}, ${dailyMinutes} minutes, so ${agent.name} cannot answer until the day ends (UTC).`,
					"budget-limit",
					"The workspace's daily sandbox time limit was reached. Retry when the day resets.",
				);
			}
		}
		if (sandboxesInUse(this.#db, conversation, now, idle) >= MAX_WORKSPACE_SANDBOXES) {
			return refused(
				`The workspace's conversations are using all ${MAX_WORKSPACE_SANDBOXES} of its sandboxes, so ${agent.name} cannot answer now. A sandbox is free again ${idle} minutes after its conversation's last turn.`,
				"waiting-for-slot",
			);
		}
		return null;
	}

	/** Seconds of sandbox time the workspace's conversations use today (UTC), for its limit. */
	sandboxSecondsToday(): number {
		const now = Date.now();
		const today = utcDay(now);
		return sandboxSeconds(this.#db, today.start, today.end, now, sandboxIdleMinutes(this.#env()));
	}

	/** Seconds of sandbox time the workspace's conversations use this month (UTC), for its limit. */
	sandboxSecondsThisMonth(): number {
		const now = Date.now();
		return this.sandboxSecondsInMonth(utcMonth(now), now);
	}

	sandboxSecondsInMonth(month: UtcMonth, now: number): number {
		return sandboxSeconds(this.#db, month.start, month.end, now, sandboxIdleMinutes(this.#env()));
	}

	sandboxMeasurement(
		month: UtcMonth,
		now: number,
	): { seconds: number; measurement: MeterMeasurement } {
		const covered = new Map<string, number>();
		const seconds = sandboxSeconds(
			this.#db,
			month.start,
			month.end,
			now,
			sandboxIdleMinutes(this.#env()),
			undefined,
			covered,
		);
		return { seconds, measurement: { at: now, secondsByRun: Object.fromEntries(covered) } };
	}

	/**
	 * US dollars the workspace's runs spent on Workers AI today (UTC), at its list prices, for the
	 * deployment's daily limit. The deployment pays for them.
	 */
	workersAiSpentToday(): number {
		const today = utcDay(Date.now());
		return providerCost(this.#db, "workers-ai", today.start, today.end) / 1_000_000;
	}
}

/** What a model-key cap is asked about: a turn of an agent, or a step of a wiki. */
interface Asking {
	model: string;
	/** What cannot happen, as the refusal says it. */
	cannot: string;
	/** What to do about a model with no prices. */
	choose: string;
	/** What it holds while it runs, in millionths of a dollar. */
	ceiling: number;
}

/**
 * The refusal for a model-key cap that is not used up: what is left is less than one turn holds, or
 * running turns hold it for now. Null when neither is so. Amounts are in millionths of a dollar.
 */
function shortOfCap(
	label: "daily" | "monthly",
	limit: number,
	cannot: string,
	{ cap, spent, reserved, ceiling }: Record<"cap" | "spent" | "reserved" | "ceiling", number>,
): TurnRefusal | null {
	if (spent >= cap) return null;
	const named = `this workspace's model-key ${label} cap, $${limit}`;
	if (spent + ceiling > cap) {
		return refused(
			`A turn holds $${ceiling / 1_000_000} while it runs, more than is left of ${named}, so ${cannot}. An owner or admin can raise the cap in the model settings.`,
			"budget-limit",
			"Less is left of the workspace's model-key cap than one turn holds.",
		);
	}
	// What asks with no ceiling of its own still needs something left: held to the last cent is held.
	if (spent + reserved < cap && spent + reserved + ceiling <= cap) return null;
	return refused(
		`Running turns hold the rest of ${named}, so ${cannot} yet. Try again when one finishes.`,
		"budget-limit",
		"Running turns hold the rest of the workspace's model-key cap. Retry when one finishes.",
	);
}
