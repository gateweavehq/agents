import { Link } from "@tanstack/react-router";
import { DateTime } from "#/components/time";

/**
 * One line on an agent's page while saved cases have not run with its setup of today, with a link
 * to each. It starts and blocks nothing.
 */
export function CasesNotRun({
	slug,
	cases,
}: {
	slug: string;
	cases: { runId: string; startedAt: number }[];
}) {
	if (cases.length === 0) return null;
	return (
		<p className="rounded-lg border p-3 text-sm">
			{cases.length === 1
				? "1 saved case has not been run with this setup:"
				: `${cases.length} saved cases have not been run with this setup:`}{" "}
			{cases.map(({ runId, startedAt }, index) => (
				<span key={runId}>
					{index > 0 && ", "}
					<Link
						to="/$workspace/runs/$runId"
						params={{ workspace: slug, runId }}
						className="underline underline-offset-4"
					>
						case of <DateTime at={startedAt} />
					</Link>
				</span>
			))}
		</p>
	);
}
