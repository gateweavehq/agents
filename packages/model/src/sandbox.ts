/**
 * Sandboxes: a Linux machine for each conversation with an agent run by Gateweave, where its turns
 * run commands and read and write files. A deployment offers them when it has the container
 * binding; these are the pure parts the registry, the runtime and the app share.
 */

/**
 * What a deployment has when it offers sandboxes: the binding of their Durable Objects, and the
 * workspaces it offers them to.
 */
export interface SandboxSettings {
	SANDBOX?: unknown;
	/**
	 * The ids of the workspaces that may use sandboxes, separated by commas or spaces; every
	 * workspace when unset or empty. Gateweave Cloud offers them by invitation.
	 */
	SANDBOX_WORKSPACES?: string;
	/** Minutes of sandbox time each workspace may use in a day (UTC); no limit when unset or empty. */
	SANDBOX_DAILY_MINUTES?: string;
	/** Minutes of sandbox time each workspace may use in a month (UTC). No limit when unset or empty. */
	SANDBOX_MONTHLY_MINUTES?: string;
	/**
	 * Minutes without a request after which a sandbox stops, and its files go with it; the default
	 * when unset. A mistyped value keeps the default: a sandbox that stops at once would lose
	 * every turn's checkout.
	 */
	SANDBOX_IDLE_MINUTES?: string;
	/**
	 * US dollars the deployment may spend on sandboxes in a month (UTC), as `SANDBOX_SECOND_PRICE`
	 * prices them; no limit when unset or empty. The deployment's meter adds up its workspaces.
	 */
	SANDBOX_MONTHLY_BUDGET?: string;
	/** The binding of the meter's Durable Object, which a monthly budget needs. */
	SANDBOX_METER?: unknown;
	/**
	 * What a single turn reserves, in US dollars at list prices, against the workspace's
	 * model-key caps and the server's Workers AI limit as it begins; no reservation when unset or
	 * empty. It reserves at admission: it does not count toward the sandbox budget, which is
	 * priced in seconds, and it does not stop a turn that is already running.
	 */
	SANDBOX_TURN_COST?: string;
	/**
	 * What a single turn reserves, in seconds of sandbox time, against the workspace's sandbox
	 * minute limits and the server's monthly sandbox budget as it begins; no reservation when
	 * unset or empty. It reserves at admission: it does not stop a turn that is already running.
	 */
	SANDBOX_TURN_SECONDS?: string;
}

/** The machine a sandbox runs on: Cloudflare's `standard-1`, with ½ vCPU, 4 GiB of memory and 8 GB of disk. */
export const SANDBOX_INSTANCE = "standard-1";

/**
 * The most one second of a sandbox costs, in US dollars, at Cloudflare's list prices for its
 * machine: 4 GiB of memory at $0.0000025 a GiB-second, ½ vCPU at $0.000020 a vCPU-second while
 * busy, and 8 GB of disk at $0.00000007 a GB-second. It counts the sandbox as busy all along and
 * takes nothing off for what the Workers Paid plan includes, so budgets err on the safe side.
 */
export const SANDBOX_SECOND_PRICE = 4 * 0.0000025 + 0.5 * 0.00002 + 8 * 0.00000007;

/**
 * Minutes without a request after which a sandbox stops, and its files go with it. The default
 * when the deployment sets none: a follow-up turn within it reuses the checkout and installed
 * packages, and after it the next turn pays for them again.
 */
export const SANDBOX_IDLE_MINUTES = 5;

/**
 * The minutes a deployment's sandboxes stay up without a request; its setting, or the default.
 * At most 300: the container's inactivity timeout holds six hours, and an engine turn adds its
 * own hour on top.
 */
export function sandboxIdleMinutes(settings: SandboxSettings): number {
	const text = String(settings.SANDBOX_IDLE_MINUTES ?? "").trim();
	if (text === "") return SANDBOX_IDLE_MINUTES;
	const value = Number(text);
	return Number.isFinite(value) && value > 0 && value <= 300 ? value : SANDBOX_IDLE_MINUTES;
}

/** The estimated cost of `seconds` of sandbox time, in millionths of a dollar, as runs count cost. */
export function sandboxCost(seconds: number): number {
	return Math.round(seconds * SANDBOX_SECOND_PRICE * 1_000_000);
}

/** The longest a run goes on before it is taken as cut short, and will not report back. */
export const RUN_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * The sandbox time a run accounts for, in seconds: from its start until its conversation's next
 * turn with a sandbox (`nextTurn`), or until `SANDBOX_IDLE_MINUTES` after it ended, whichever comes
 * first. The minutes after a turn count as soon as it ends, as the limits count them, since the
 * sandbox runs them anyway. A run still going counts until `now`; one that never reported back
 * until `RUN_TIMEOUT_MS` cut it short. Null for a run without a sandbox.
 */
export function sandboxRunSeconds(
	run: { sandbox: boolean; status: string; startedAt: number; endedAt: number | null },
	nextTurn: number | null,
	now: number,
	idleMinutes = SANDBOX_IDLE_MINUTES,
): number | null {
	if (!run.sandbox) return null;
	const { startedAt } = run;
	let end: number;
	if (run.endedAt === null && run.status === "running" && now - startedAt < RUN_TIMEOUT_MS) {
		end = Math.max(now, startedAt);
	} else {
		const ended = run.endedAt ?? startedAt + RUN_TIMEOUT_MS;
		end = ended + idleMinutes * 60_000;
	}
	if (nextTurn !== null) end = Math.min(end, nextTurn);
	return Math.max(0, end - startedAt) / 1000;
}

/**
 * Most sandboxes one workspace's conversations have at once. A sandbox counts from its first turn
 * until `SANDBOX_IDLE_MINUTES` after its last; the deployment's account pays for each.
 */
export const MAX_WORKSPACE_SANDBOXES = 3;

/** Why an agent with a sandbox cannot answer on a server that runs none. */
export const SANDBOX_NOT_OFFERED = "This server does not run sandboxes";

/** Why an agent with a sandbox cannot answer in a workspace the server has not invited. */
export const SANDBOX_NOT_INVITED = "This server runs sandboxes only for the workspaces it invites";

/** Whether the deployment offers sandboxes. */
export function sandboxOffered(settings: SandboxSettings): boolean {
	return settings.SANDBOX !== undefined;
}

/**
 * How the deployment offers sandboxes to a workspace: to it, only to the workspaces it invites
 * (not this one), or to none.
 */
export type SandboxOffer = "offered" | "by-invitation" | "none";

export function sandboxOfferTo(settings: SandboxSettings, workspaceId: string): SandboxOffer {
	if (!sandboxOffered(settings)) return "none";
	const invited = (settings.SANDBOX_WORKSPACES ?? "").split(/[\s,]+/).filter(Boolean);
	return invited.length === 0 || invited.includes(workspaceId) ? "offered" : "by-invitation";
}

/** The deployment's limits on sandbox time; null where it sets none. */
export interface SandboxLimits {
	/** Minutes each workspace may use in a day (UTC). */
	dailyMinutes: number | null;
	/** Minutes each workspace may use in a month (UTC). */
	monthlyMinutes: number | null;
	/** US dollars the deployment may spend in a month (UTC). */
	monthlyBudget: number | null;
	/** US dollars one turn may cost at most, reserved as it begins. */
	turnCost: number | null;
	/** Seconds of sandbox time one turn may use at most, reserved as it begins. */
	turnSeconds: number | null;
}

/** A setting that is not a number allows nothing, so a mistyped limit never lifts it. */
export function sandboxLimits(settings: SandboxSettings): SandboxLimits {
	return {
		dailyMinutes: limit(settings.SANDBOX_DAILY_MINUTES),
		monthlyMinutes: limit(settings.SANDBOX_MONTHLY_MINUTES),
		monthlyBudget: limit(settings.SANDBOX_MONTHLY_BUDGET),
		turnCost: limit(settings.SANDBOX_TURN_COST),
		turnSeconds: limit(settings.SANDBOX_TURN_SECONDS),
	};
}

function limit(setting: unknown): number | null {
	// Wrangler passes a number in `vars` as a number.
	const text = String(setting ?? "").trim();
	if (text === "") return null;
	const value = Number(text);
	return Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Shares of a monthly sandbox limit, in percent, at which its recipients hear of it. */
export const SANDBOX_BUDGET_ALERTS = [80, 100] as const;

export type SandboxBudgetShare = (typeof SANDBOX_BUDGET_ALERTS)[number];

/** A share of the month's budget that the deployment's sandboxes have just spent. */
export interface SandboxBudgetPassed {
	share: SandboxBudgetShare;
	/** US dollars spent in the month so far. */
	spent: number;
	budget: number;
	/** The month, such as `2026-10` (UTC). */
	month: string;
}

/** A share of the month's sandbox minutes that a workspace has just used. */
export interface SandboxMinutesPassed {
	share: SandboxBudgetShare;
	minutes: number;
	cap: number;
	month: string;
	/** The first day of the next UTC month, as `YYYY-MM-DD`. */
	resetsOn: string;
}

/** Why an agent with a sandbox cannot answer once its workspace has used the day's minutes. */
export const SANDBOX_DAY_USED = "This workspace has used its sandbox time for today";

/** Why an agent with a sandbox cannot answer once its workspace has used the month's minutes. */
export const SANDBOX_MONTH_USED = "This workspace has used its sandbox time for this month";

/** Why an agent with a sandbox cannot answer once the deployment has spent the month's budget. */
export const SANDBOX_BUDGET_SPENT = "This server has spent its sandbox budget for the month";

/** Where a sandbox checks out its agent's repository. */
export const SANDBOX_REPOSITORY_PATH = "/workspace/repo";

/**
 * The repository a turn's sandbox checks out, as the registry hands it to the runtime. It only
 * names the repository: the Worker mints a token for each of the sandbox's requests to GitHub, so
 * none travels with a turn or enters the sandbox.
 */
export interface SandboxRepository {
	owner: string;
	name: string;
	/** GitHub's id for the repository, which a token is scoped to. */
	externalId: string;
	/** The GitHub App installation that reaches it. */
	installationId: string;
	defaultBranch: string;
}

/** The branch a conversation's sandbox works on, made from the repository's default branch. */
export function conversationBranch(conversationId: string): string {
	return `gateweave/${conversationId}`;
}

/**
 * The tool of a turn whose sandbox has a repository that pushes the conversation's branch and
 * opens a pull request from it. The chat shows its calls by the pull request they made.
 */
export const PULL_REQUEST_TOOL = "open_pull_request";

/** What `PULL_REQUEST_TOOL` answers with when it made or updated the pull request. */
export interface PullRequestOutcome {
	/** `owner/name`. */
	repository: string;
	number: number;
	url: string;
	/** Whether this call opened it, or pushed to one the conversation had open. */
	opened: boolean;
	/** The commit the branch is at now. */
	head: string;
	/**
	 * How the repository's checks went (`./checks.ts`), when it has any: all passed, some did not
	 * and the pull request says which, every check that ran passed but whether they ran on the
	 * commit could not be told, or they could not run. Left out when none are set.
	 */
	checks?: "passed" | "failed" | "unverified" | "not run";
	/** Whether the tool asked for a draft, as it does when the checks did not pass. */
	draft?: boolean;
	/** What the model should know of the checks, in words. */
	note?: string;
	/**
	 * Why the pull request is a draft, in words the tool makes of the checks' status and of the
	 * files the branch changes. It holds no output of any command, so it may be kept and shown.
	 */
	draftReason?: string;
	/**
	 * The pull request as GitHub has it, for the card the chat draws of the call. Left out by an
	 * answer from before these were kept, which the card draws without.
	 */
	title?: string;
	/** The branch it is from. */
	branch?: string;
	state?: "open" | "closed" | "merged";
	additions?: number;
	deletions?: number;
	changedFiles?: number;
}
