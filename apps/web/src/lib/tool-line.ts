import { isWouldRefuse, type RunSpan } from "@gateweave/agents-model";

type ToolSpan = Extract<RunSpan, { kind: "tool" }>;

/** How a tool span's line reads: what the call did, and any policy finding beside it. */
export function toolLine(span: ToolSpan): {
	status: "running" | "ok" | "error" | "refused";
	warning?: string;
} {
	// A report-only refusal let the call through, so the line says what the call did and keeps the
	// finding next to it, in words a screen reader hears too.
	const status = span.status === "would_refuse" ? "ok" : span.status;
	if (!isWouldRefuse(span)) return { status };
	return {
		status,
		warning: "The target policy would refuse this call (report only, not enforced)",
	};
}
