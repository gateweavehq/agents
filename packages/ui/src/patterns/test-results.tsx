import { Check, CircleDashed, X } from "lucide-react";
import { TraceIcon, TraceLine, TraceTitle } from "../trace";

export const CHECK_STATUSES = ["pass", "fail", "pending", "skipped"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

const WORDS: Record<CheckStatus, string> = {
	pass: "Passed",
	fail: "Failed",
	pending: "Waiting",
	skipped: "Skipped",
};

/** The checks run on one exact commit, each with its result. AI Elements' Test Results. */
export function TestResults({
	head,
	checks,
}: {
	/** The full commit the checks ran on. */
	head: string;
	checks: { name: string; status: CheckStatus }[];
}) {
	const failed = checks.filter((check) => check.status === "fail").length;
	return (
		<section data-pattern="test-results" className="space-y-2 rounded-lg border p-3">
			<h3 className="font-medium text-sm">
				Checks on <span className="font-mono text-xs">{head}</span>
			</h3>
			<p className="text-muted-foreground text-xs">
				{failed === 0 ? "No check failed." : `${failed} of ${checks.length} failed.`}
			</p>
			<ul className="space-y-1">
				{checks.map((check) => {
					const Icon = check.status === "pass" ? Check : check.status === "fail" ? X : CircleDashed;
					return (
						<li key={check.name}>
							<TraceLine status={check.status === "fail" ? "error" : undefined}>
								<TraceIcon>
									<Icon />
								</TraceIcon>
								<TraceTitle>{check.name}</TraceTitle>
								<span className="text-xs">{WORDS[check.status]}</span>
							</TraceLine>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
