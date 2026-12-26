import type { ReactNode } from "react";
import { TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger } from "../trace";

/**
 * A run another agent did for this one, closed until asked for: its name opens it, and what it
 * says about itself sits beside the name. AI Elements' Subagent, on Base UI's Collapsible, which
 * gives the name its `aria-expanded` and `aria-controls`.
 */
export function Subagent({
	name,
	aside,
	open,
	onOpenChange,
	children,
}: {
	name: string;
	/** Beside the name, outside the button: status, numbers, links. */
	aside?: ReactNode;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
}) {
	return (
		<TraceCollapsible
			open={open}
			onOpenChange={(next) => onOpenChange(next)}
			data-pattern="subagent"
			className="gap-1"
		>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
				<TraceCollapsibleTrigger className="h-7 px-1.5 font-medium text-foreground text-xs">
					{name}
				</TraceCollapsibleTrigger>
				{aside}
			</div>
			<TraceCollapsibleContent className="text-foreground">{children}</TraceCollapsibleContent>
		</TraceCollapsible>
	);
}
