import { Check, Circle, CircleDot, X } from "lucide-react";
import { TraceIcon, TraceLine, TraceTitle } from "../trace";
import { lineStatus, STATUS_WORDS, type StepStatus } from "./status";

const ICONS: Record<StepStatus, typeof Check> = {
	pending: Circle,
	running: CircleDot,
	ok: Check,
	error: X,
	refused: X,
};

/** The steps an agent said it would take, each with where it stands. AI Elements' Plan. */
export function Plan({
	title,
	steps,
}: {
	title: string;
	steps: { label: string; status: StepStatus }[];
}) {
	return (
		<section data-pattern="plan" className="space-y-2 rounded-lg border p-3">
			<h3 className="font-medium text-sm">{title}</h3>
			<ol className="space-y-1">
				{steps.map((step, index) => {
					const Icon = ICONS[step.status];
					return (
						// biome-ignore lint/suspicious/noArrayIndexKey: the steps are a fixed list, in order
						<li key={index}>
							{/* The icon says where a step stands. Its text is there to read, so it neither fades nor
							    pulses: a plan is what was said once, and nothing here still runs. */}
							<TraceLine status={lineStatus(step.status) === "error" ? "error" : undefined}>
								<TraceIcon>
									<Icon />
								</TraceIcon>
								<TraceTitle className="whitespace-normal">{step.label}</TraceTitle>
								<span className="sr-only">{STATUS_WORDS[step.status]}</span>
							</TraceLine>
						</li>
					);
				})}
			</ol>
		</section>
	);
}
