import type { Run, RunStatus, RunTotal } from "@gateweave/agents-model";
import { LoaderCircle } from "lucide-react";
import { formatCost, formatDuration, formatTokens } from "#/lib/usage";
import { cn } from "#/lib/utils";

const STATUSES: Record<RunStatus, { label: string; className: string }> = {
	running: { label: "Running", className: "text-sky-700 dark:text-sky-400" },
	succeeded: { label: "Succeeded", className: "text-emerald-700 dark:text-emerald-400" },
	failed: { label: "Failed", className: "text-destructive" },
	stopped: { label: "Stopped", className: "text-muted-foreground" },
	interrupted: { label: "Interrupted", className: "text-amber-700 dark:text-amber-400" },
	"step-limit": { label: "Step limit reached", className: "text-amber-700 dark:text-amber-400" },
	refused: { label: "Refused", className: "text-destructive" },
};

/** What a chat reply says of a run that did not end as it should, or null when it needs no word. */
export function replyEnding(status: RunStatus): string | null {
	return status === "running" || status === "succeeded" ? null : STATUSES[status].label;
}

/** Why a run shows no estimated cost. */
export function noCostText(status: RunStatus): string {
	if (status === "running") return "Pending";
	if (status === "interrupted") return "Not reported";
	return "No prices for this model";
}

/** How a run ended, or that it is still going. */
export function RunStatusBadge({ status }: { status: RunStatus }) {
	const { label, className } = STATUSES[status];
	return (
		<span
			className={cn(
				"inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs whitespace-nowrap",
				className,
			)}
		>
			{status === "running" && <LoaderCircle aria-hidden className="size-3 animate-spin" />}
			{label}
		</span>
	);
}

/**
 * How long a run took, or has taken so far. A run closed for never reporting back has no end, and
 * no duration.
 */
function runDuration(run: Pick<Run, "status" | "startedAt" | "endedAt">, now: number): string {
	const end = run.endedAt ?? (run.status === "running" ? now : null);
	return end === null ? "Unknown" : formatDuration(Math.max(0, end - run.startedAt));
}

/**
 * A run's duration, in an element of its own. Without a shared clock, a running duration can
 * differ during hydration. Allow that text to differ so React keeps the server-rendered page.
 */
export function RunDuration({
	run,
	now,
}: {
	run: Pick<Run, "status" | "startedAt" | "endedAt">;
	now?: number;
}) {
	return (
		<span suppressHydrationWarning={now === undefined}>{runDuration(run, now ?? Date.now())}</span>
	);
}

/** "1.2K in · 300 out". */
export function tokensUsed({
	inputTokens,
	outputTokens,
}: Pick<Run, "inputTokens" | "outputTokens">) {
	return `${formatTokens(inputTokens)} in · ${formatTokens(outputTokens)} out`;
}

/**
 * What a run and the runs nested under it cost, by the providers' list prices. Runs still going
 * have no cost yet, and runs of models without prices are left out, as it says.
 */
export function TotalCost({ total }: { total: RunTotal }) {
	const priced = total.runs - total.running - total.unpriced;
	if (priced === 0) {
		return (
			<span className="text-xs text-muted-foreground">
				{total.unpriced > 0 ? "Not priced" : "Pending"}
			</span>
		);
	}
	return (
		<>
			{formatCost(total.cost)}
			{total.unpriced > 0 && (
				<span className="block text-xs text-muted-foreground">{total.unpriced} not priced</span>
			)}
		</>
	);
}

/**
 * The sandbox time a run and the runs nested under it took, and what it is estimated to cost at
 * the machine's list price, apart from the models' cost; nothing when none had a sandbox.
 */
export function SandboxCost({ total }: { total: RunTotal }) {
	if (total.sandboxSeconds === 0) return null;
	return (
		<span
			className="block text-xs text-muted-foreground"
			title={`${formatDuration(total.sandboxSeconds * 1000)} of sandbox time`}
		>
			+ {formatCost(total.sandboxCost)} sandbox
		</span>
	);
}
