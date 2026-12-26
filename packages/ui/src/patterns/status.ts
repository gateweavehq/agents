/** The states a step of a run can be in, shared by every pattern that shows one. */
export const STEP_STATUSES = ["pending", "running", "ok", "error", "refused"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

/** The words a screen reader hears for a status the eye reads from an icon or a color. */
export const STATUS_WORDS: Record<StepStatus, string> = {
	pending: "Not started",
	running: "Running",
	ok: "Done",
	error: "Failed",
	refused: "Refused",
};

/** The trace line's own status, which styles the line. */
export function lineStatus(status: StepStatus): "running" | "error" | "pending" | undefined {
	if (status === "ok") return undefined;
	if (status === "refused") return "error";
	return status;
}
