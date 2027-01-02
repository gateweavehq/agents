import { useNavigate } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { message } from "#/components/registry/triggers";
import { Button } from "#/components/ui/button";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { deleteFlow, stopFlowRun } from "#/lib/flows";

/**
 * Deletes a flow after asking. One with a run that has not ended is not deleted; the next question
 * then offers to stop that run first.
 */
export function DeleteFlow({ slug, flowId, name }: { slug: string; flowId: string; name: string }) {
	const navigate = useNavigate();
	const [asking, setAsking] = useState(false);
	/** The runs that stand in the way. */
	const [open, setOpen] = useState<string[]>([]);

	/** The runs that stood in the way; none when the flow was deleted, or could not be. */
	async function remove(): Promise<string[]> {
		try {
			const left = await deleteFlow({ data: { slug, flowId } });
			if (left.open.length > 0) return left.open;
			toast.success(`${name} was deleted`, { description: "Its runs can still be read." });
			await navigate({
				to: "/$workspace/flows",
				params: { workspace: slug },
				// Changes that were not saved have nothing left to be saved to.
				ignoreBlocker: true,
			});
		} catch (failure) {
			toast.error("Could not delete the flow", { description: message(failure) });
		}
		return [];
	}

	async function stopAndRemove() {
		const failures: string[] = [];
		for (const runId of open) {
			// One that ended meanwhile cannot be stopped, and need not be.
			await stopFlowRun({ data: { slug, runId } }).catch((failure) =>
				failures.push(message(failure)),
			);
		}
		const left = await remove();
		if (left.length > 0) {
			toast.error("The flow was not deleted", {
				description: failures[0] ?? "Another run of it began meanwhile. Try again.",
			});
		}
	}

	return (
		<>
			<Button variant="ghost" size="sm" onClick={() => setAsking(true)}>
				<Trash2 />
				<span className="sr-only sm:not-sr-only">Delete</span>
			</Button>
			{asking && (
				<ConfirmDialog
					title={`Delete ${name}?`}
					confirmLabel="Delete flow"
					onConfirm={async () => setOpen(await remove())}
					onClose={() => setAsking(false)}
				>
					Its schedule, its webhook address and the webhook's secret go with it. The runs it had can
					still be read.
				</ConfirmDialog>
			)}
			{open.length > 0 && (
				<ConfirmDialog
					title={open.length === 1 ? "A run has not ended" : `${open.length} runs have not ended`}
					confirmLabel="Stop and delete"
					onConfirm={stopAndRemove}
					onClose={() => setOpen([])}
				>
					{name} cannot be deleted while a run of it is under way or waits for an answer. Stop{" "}
					{open.length === 1 ? "it" : "them"} and delete the flow? What was already sent, such as an
					issue or a request, stays sent.
				</ConfirmDialog>
			)}
		</>
	);
}
