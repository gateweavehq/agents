import { Link } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { RunStatusBadge } from "#/components/runs/run-labels";
import { DateTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { Textarea } from "#/components/ui/textarea";
import { pressKeys } from "#/lib/press-keys";
import { runCaseAgain, type SavedCase, setCaseMessage } from "#/lib/runs";

/**
 * A saved case on its run's page: the message it is run with, the button that runs it again and
 * the runs so far. Whether a run did well is for the person to judge from the run.
 */
export function SavedCaseRuns({
	slug,
	runId,
	savedCase,
	onChange,
}: {
	slug: string;
	runId: string;
	savedCase: SavedCase;
	/** Reads the case again, after it was written or run. */
	onChange: () => Promise<unknown>;
}) {
	const saved = savedCase.message ?? "";
	const [message, setMessage] = useState(saved);
	const [pending, setPending] = useState(false);
	const [refusal, setRefusal] = useState<string | null>(null);
	const unsaved = message.trim() !== saved;
	const [presses] = useState(pressKeys);

	async function runAgain() {
		// Another message is another thing to run.
		const press = `${runId}\n${saved}`;
		await runCaseAgain({ data: { slug, runId, pressKey: presses.keyOf(press) } });
		presses.answered(press);
	}

	async function act(change: () => Promise<unknown>, done: string) {
		setPending(true);
		setRefusal(null);
		try {
			await change();
			toast.success(done);
		} catch (failure) {
			setRefusal(failure instanceof Error ? failure.message : "Something went wrong");
		}
		// A refused run can be in the list too.
		await onChange();
		setPending(false);
	}

	function write(event: FormEvent) {
		event.preventDefault();
		if (pending || !message.trim()) return;
		void act(
			() => setCaseMessage({ data: { slug, runId, message: message.trim() } }),
			"Message saved",
		);
	}

	return (
		<section aria-labelledby="case-runs" className="space-y-4 rounded-lg border p-4">
			<h2 id="case-runs" className="text-sm font-medium">
				Run this case again
			</h2>
			<form method="post" onSubmit={write} className="space-y-2">
				<label htmlFor="case-message" className="block text-sm">
					Message to run it with
				</label>
				<Textarea
					id="case-message"
					value={message}
					onChange={(event) => setMessage(event.target.value)}
					maxLength={10_000}
					rows={3}
					disabled={pending}
				/>
				<Button
					type="submit"
					size="sm"
					variant="outline"
					disabled={pending || !unsaved || !message.trim()}
				>
					Save message
				</Button>
			</form>
			<div className="space-y-2">
				<Button
					type="button"
					size="sm"
					disabled={pending || !saved || unsaved}
					aria-describedby="case-run-effect"
					onClick={() => act(runAgain, "The case is running")}
				>
					<RotateCcw aria-hidden="true" />
					Run again
				</Button>
				<p id="case-run-effect" className="text-xs text-muted-foreground">
					Works at the case's commit, publishes nothing, and costs like a normal run.
					{!saved && " Write and save the message first."}
				</p>
				{refusal && (
					<p role="alert" className="break-words text-sm text-destructive">
						{refusal}
					</p>
				)}
			</div>
			{savedCase.runs.length === 0 ? (
				<p className="text-sm text-muted-foreground">It has not been run again yet.</p>
			) : (
				<ul aria-label="Runs of this case" className="divide-y rounded-lg border">
					{savedCase.runs.map((run) => (
						<li key={run.runId} className="space-y-1 p-3 text-sm">
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
								<RunStatusBadge status={run.status} />
								<Link
									to="/$workspace/runs/$runId"
									params={{ workspace: slug, runId: run.runId }}
									className="underline underline-offset-4"
								>
									<DateTime at={run.startedAt} />
								</Link>
								<span className="text-muted-foreground">
									{run.currentSetup ? "Today's setup" : "An earlier setup"}
								</span>
							</div>
							{run.error && <p className="break-words text-muted-foreground">{run.error}</p>}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
