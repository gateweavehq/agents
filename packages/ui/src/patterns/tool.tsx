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
	meta,
}: {
	server: string;
	tool: string;
	status: StepStatus;
	meta?: ReactNode;
}) {
	return (
		<TraceLine status={lineStatus(status)} data-pattern="tool">
			<TraceIcon>
				<Wrench />
			</TraceIcon>
			<TraceTitle className="text-foreground">
				{server}
				<span className="mx-1 text-muted-foreground">·</span>
				<span className="font-mono text-xs">{tool}</span>
			</TraceTitle>
			<span className="sr-only">{STATUS_WORDS[status]}</span>
			{meta !== undefined && <TraceDescription className="text-xs">{meta}</TraceDescription>}
		</TraceLine>
	);
}
