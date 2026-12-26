import { Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { TraceDescription, TraceIcon, TraceLine, TraceTitle } from "../trace";
import { lineStatus, STATUS_WORDS, type StepStatus } from "./status";

/**
 * A tool call the agent made: the server and the tool, how it went, and a line of numbers. AI
 * Elements' Tool, built on Trace as the pattern describes.
 */
export function Tool({
	server,
	tool,
	status,
	warning,
	meta,
}: {
	server: string;
	tool: string;
	status: StepStatus;
	/** A policy finding to show next to how the call went, such as a report-only refusal. */
	warning?: string;
	meta?: ReactNode;
}) {
	return (
		// A finding goes below the name on a phone, where beside it the name would shrink to a letter.
		<TraceLine
			status={lineStatus(status)}
			data-pattern="tool"
			className={warning === undefined ? undefined : "flex-wrap gap-y-1"}
		>
			<TraceIcon>
				<Wrench />
			</TraceIcon>
			<TraceTitle className="max-w-[calc(100%-1.5rem)] self-baseline text-foreground">
				{server}
				<span className="mx-1 text-muted-foreground">·</span>
				<span className="font-mono text-xs">{tool}</span>
			</TraceTitle>
			<span className="sr-only">{STATUS_WORDS[status]}</span>
			{warning !== undefined && (
				<span className="text-amber-700 text-xs max-sm:basis-full dark:text-amber-300">
					{warning}
				</span>
			)}
			{meta !== undefined && <TraceDescription className="text-xs">{meta}</TraceDescription>}
		</TraceLine>
	);
}
