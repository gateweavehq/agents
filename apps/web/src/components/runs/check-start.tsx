import type { RunCheckStart } from "@gateweave/agents-model";
import { CircleX } from "lucide-react";
import { checkPullUrl } from "#/lib/check-continuation";

/**
 * That a failed check started a run, with the checks and the pull request. The names come from
 * GitHub: they are shown as text, never read as markup.
 */
export function CheckStartNote({ start, className }: { start: RunCheckStart; className?: string }) {
	const pull = `${start.repository}#${start.number}`;
	const url = checkPullUrl(start.repository, start.number);
	return (
		<p className={className}>
			<CircleX aria-hidden className="mr-1.5 inline size-3.5 align-[-2px]" />
			Started by a failed check
			{start.checks.length > 0 && (
				<>
					: <span className="font-medium break-all">{start.checks.join(", ")}</span>
				</>
			)}
			{" on "}
			{url ? (
				<a
					href={url}
					target="_blank"
					rel="noreferrer"
					className="font-medium break-all text-foreground underline underline-offset-4"
				>
					{pull}
				</a>
			) : (
				<span className="break-all">{pull}</span>
			)}
		</p>
	);
}
