import type { ModelProvider, ReviewGatePass, SandboxOffer } from "@gateweave/agents-model";
import { GitPullRequest, type LucideIcon, ScanSearch, Tags } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PullRequestReviewDialog } from "#/components/registry/pull-request-review-dialog";
import { TrackTriageDialog } from "#/components/registry/track-triage-dialog";
import { TrackWorkDialog } from "#/components/registry/track-work-dialog";
import { Button } from "#/components/ui/button";
import { useWorkspace } from "#/components/workspace/context";
import { availableProviders } from "#/lib/available-providers";
import { getProviderKeys } from "#/lib/providers";

/** Agents set up in one step, with everything they need around them. */
export function ReadyMade({
	gate,
	openReview = false,
	onOpened,
}: {
	gate: ReviewGatePass | null;
	/** Opens the review's dialog at once: a first step on the overview leads to it. */
	openReview?: boolean;
	onOpened?: () => void;
}) {
	const { slug } = useWorkspace();
	const [open, setOpen] = useState<{
		which: "triage" | "work" | "review";
		available: ModelProvider[];
		sandbox: SandboxOffer;
	} | null>(null);
	const [loading, setLoading] = useState(false);
	const reviewGate = gate;

	async function choose(which: "triage" | "work" | "review") {
		setLoading(true);
		try {
			const keys = await getProviderKeys({ data: slug });
			setOpen({ which, available: availableProviders(keys), sandbox: keys?.sandbox ?? "none" });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Something went wrong");
		} finally {
			setLoading(false);
		}
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: once for each time the address asks
	useEffect(() => {
		if (!openReview) return;
		if (reviewGate) void choose("review");
		onOpened?.();
	}, [openReview]);

	return (
		<section className="space-y-3">
			<h2 className="text-sm font-medium">Ready-made</h2>
			<ReadyMadeCard
				icon={Tags}
				title="Triage Track issues"
				description="Labels, prioritizes and comments on each new issue in Gateweave Track, and points out likely duplicates."
				disabled={loading}
				onSetUp={() => choose("triage")}
			/>
			<ReadyMadeCard
				icon={GitPullRequest}
				title="Work on Track issues"
				description="Takes the Gateweave Track issues assigned to it, works on each in a sandbox with your repository, opens a pull request and reports back on the issue."
				disabled={loading}
				onSetUp={() => choose("work")}
			/>
			{reviewGate && (
				<ReadyMadeCard
					icon={ScanSearch}
					title="Review pull requests"
					description="Reviews pull requests this workspace's agents open in one repository, as a second reader, never the approval."
					disabled={loading}
					onSetUp={() => choose("review")}
				/>
			)}
			{open?.which === "triage" && (
				<TrackTriageDialog available={open.available} onClose={() => setOpen(null)} />
			)}
			{open?.which === "work" && (
				<TrackWorkDialog
					available={open.available}
					sandboxOffer={open.sandbox}
					onClose={() => setOpen(null)}
				/>
			)}
			{open?.which === "review" && reviewGate && (
				<PullRequestReviewDialog
					available={open.available}
					sandboxOffer={open.sandbox}
					gate={reviewGate}
					onClose={() => setOpen(null)}
				/>
			)}
		</section>
	);
}

function ReadyMadeCard({
	icon: Icon,
	title,
	description,
	disabled,
	onSetUp,
}: {
	icon: LucideIcon;
	title: string;
	description: string;
	disabled: boolean;
	onSetUp: () => void;
}) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4">
			<div className="flex min-w-0 items-start gap-3">
				<Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
				<div className="space-y-1">
					<p className="text-sm font-medium">{title}</p>
					<p className="text-sm text-muted-foreground">{description}</p>
				</div>
			</div>
			<Button size="sm" variant="outline" onClick={onSetUp} disabled={disabled}>
				Set up
			</Button>
		</div>
	);
}
