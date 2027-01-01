import type { Asset } from "@gateweave/agents-model";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { removeFromLibrary } from "#/lib/registry";

/** What a set or server removed earlier still waits for, and the press that ends it. */
export function removalWords(agents: readonly { name: string }[], kind: Asset["kind"]): string {
	if (agents.length > 0) {
		return `Removed from the library, but still used by ${agents.map((agent) => agent.name).join(", ")}. Take it off ${agents.length === 1 ? "that agent" : `those ${agents.length} agents`}, then finish removing it here.`;
	}
	return `Removed from the library, but it still holds ${kind === "env-set" ? "stored values" : "a sign-in"}. Finish removing it to end that.`;
}

/** A removed asset has no page of its own any more, so its card ends what is left of it. */
export function FinishRemoval({
	asset,
	agents,
}: {
	asset: Asset;
	agents: readonly { name: string }[];
}) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const admin = isAdmin(useMyRole());
	const [open, setOpen] = useState(false);

	return (
		<div
			role="note"
			className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
		>
			<p>{removalWords(agents, asset.kind)}</p>
			{admin && agents.length === 0 && (
				<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
					Finish removing
				</Button>
			)}
			{open && (
				<ConfirmDialog
					title={`Finish removing ${asset.name}?`}
					confirmLabel="Remove"
					onConfirm={async () => {
						try {
							await removeFromLibrary({ data: { slug, assetId: asset.id } });
						} catch (error) {
							toast.error("Could not remove it", {
								description: error instanceof Error ? error.message : undefined,
							});
							return;
						}
						toast.success(`${asset.name} is gone`);
						await router.invalidate();
					}}
					onClose={() => setOpen(false)}
				>
					{asset.kind === "env-set"
						? "Its stored secret values are deleted. This cannot be undone."
						: "Its sign-in is forgotten. This cannot be undone."}
				</ConfirmDialog>
			)}
		</div>
	);
}
