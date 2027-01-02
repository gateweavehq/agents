import type { FlowRunState, FlowStepState } from "@gateweave/agents-model";
import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "#/lib/utils";

const STATES: Record<FlowRunState | FlowStepState, { label: string; className: string }> = {
	queued: { label: "Queued", className: "text-sky-700 dark:text-sky-400" },
	pending: { label: "Not yet", className: "text-muted-foreground" },
	running: { label: "Running", className: "text-sky-700 dark:text-sky-400" },
	waiting: { label: "Waiting", className: "text-amber-700 dark:text-amber-400" },
	succeeded: { label: "Succeeded", className: "text-emerald-700 dark:text-emerald-400" },
	failed: { label: "Failed", className: "text-destructive" },
	stopped: { label: "Stopped", className: "text-muted-foreground" },
	skipped: { label: "Not reached", className: "text-muted-foreground" },
};

function Badge({ className, children }: { className?: string; children: ReactNode }) {
	return (
		<span
			className={cn(
				"inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs whitespace-nowrap",
				className,
			)}
		>
			{children}
		</span>
	);
}

/** Where a run of a flow, or one of its steps, stands. */
export function FlowStateBadge({
	state,
	still = false,
}: {
	state: FlowRunState | FlowStepState;
	/** Whether something beside it already moves. */
	still?: boolean;
}) {
	const { label, className } = STATES[state];
	return (
		<Badge className={className}>
			{state === "running" && !still && (
				<LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />
			)}
			{label}
		</Badge>
	);
}

/** Whether a flow starts runs at all. */
export function FlowSwitchBadge({ enabled }: { enabled: boolean }) {
	return enabled ? (
		<Badge className="text-emerald-700 dark:text-emerald-400">On</Badge>
	) : (
		<Badge className="text-muted-foreground">Off</Badge>
	);
}
