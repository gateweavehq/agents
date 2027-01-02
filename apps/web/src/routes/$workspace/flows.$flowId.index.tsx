import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Play } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { DeleteFlow } from "#/components/flows/delete-flow";
import { FlowEditor } from "#/components/flows/flow-editor";
import { FlowStateBadge, FlowSwitchBadge } from "#/components/flows/flow-labels";
import { CopyField, message } from "#/components/registry/triggers";
import { DateTime, RelativeTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Label } from "#/components/ui/label";
import { Textarea } from "#/components/ui/textarea";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { inputJson, readsInput, STEP_KINDS, stepName, stepSummary } from "#/lib/flow-form";
import {
	type DeletedFlowPage,
	type FlowPage,
	type FlowRunEntry,
	getFlow,
	replaceFlowSecret,
	saveFlow,
	startFlow,
	switchFlow,
} from "#/lib/flows";
import { pressKeys } from "#/lib/press-keys";
import { useRefreshWhile } from "#/lib/refresh";
import { useDocumentTitle } from "#/lib/title";

export const Route = createFileRoute("/$workspace/flows/$flowId/")({
	loader: ({ params }) => getFlow({ data: { slug: params.workspace, flowId: params.flowId } }),
	component: FlowRoute,
});

function FlowRoute() {
	const data = Route.useLoaderData();
	useDocumentTitle(data ? ("deleted" in data ? data.deleted.name : data.flow.name) : undefined);
	useRefreshWhile(
		data?.runs.some(({ state }) => state === "queued" || state === "running") ?? false,
	);
	if (!data) return <Notice title="Flow not found" />;
	if ("deleted" in data) return <DeletedFlowView data={data} />;
	return <FlowView key={data.flow.id} data={data} />;
}

/** A deleted flow's page: its name and the runs it had, which an old link still finds. */
function DeletedFlowView({ data: { deleted, runs } }: { data: DeletedFlowPage }) {
	const { slug } = useWorkspace();
	return (
		<div className="mx-auto max-w-3xl space-y-8 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				<Link
					to="/$workspace/flows"
					params={{ workspace: slug }}
					className="text-sm text-muted-foreground hover:text-foreground"
				>
					Flows
				</Link>
				<h1 className="text-xl font-semibold tracking-tight break-words">{deleted.name}</h1>
				<p className="text-sm text-muted-foreground">
					Deleted on <DateTime at={deleted.deletedAt} />. Nothing starts it any more; its runs can
					still be read.
				</p>
			</header>
			<Runs runs={runs} flowId={deleted.id} />
		</div>
	);
}

function FlowView({ data }: { data: FlowPage }) {
	const { slug } = useWorkspace();
	const admin = isAdmin(useMyRole());
	const router = useRouter();
	const { flow, starts, choices, runs, webhookUrl } = data;
	// The version the form was opened on, or that it saved last.
	const [base, setBase] = useState(flow.version);
	// A form begins anew only when someone asks for the saved version.
	const [form, setForm] = useState(0);
	const [unsaved, setUnsaved] = useState(false);

	return (
		<div className="mx-auto max-w-3xl space-y-8 px-4 py-10 sm:px-6">
			<header className="flex flex-wrap items-end justify-between gap-4">
				<div className="min-w-0 space-y-1">
					<Link
						to="/$workspace/flows"
						params={{ workspace: slug }}
						className="text-sm text-muted-foreground hover:text-foreground"
					>
						Flows
					</Link>
					<div className="flex flex-wrap items-center gap-2">
						<h1 className="min-w-0 text-xl font-semibold tracking-tight break-words">
							{flow.name}
						</h1>
						<FlowSwitchBadge enabled={flow.enabled} />
					</div>
					{flow.enabled && starts.nextRunAt !== null && (
						<p className="text-sm text-muted-foreground">
							Starts next on <DateTime at={starts.nextRunAt} />
						</p>
					)}
				</div>
				{admin && <FlowActions data={data} unsaved={unsaved} />}
			</header>
			{webhookUrl && <Webhook data={data} url={webhookUrl} />}
			{admin ? (
				<>
					{flow.version > base && (
						<div
							role="status"
							className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
						>
							<p>Someone else changed this flow. What you wrote here cannot be saved over it.</p>
							<Button
								size="sm"
								variant="outline"
								onClick={() => {
									setBase(flow.version);
									setForm(form + 1);
								}}
							>
								Load their version
							</Button>
						</div>
					)}
					<FlowEditor
						key={form}
						first={flow.definition}
						choices={choices}
						saveLabel="Save"
						onUnsaved={setUnsaved}
						onSave={async (definition) => {
							const saved = await saveFlow({
								data: { slug, flow: { id: flow.id, baseVersion: base, definition } },
							});
							setBase(saved.version);
							toast.success("Saved. Runs that already began keep their steps");
							await router.invalidate();
						}}
					/>
				</>
			) : (
				<section className="space-y-3">
					<h2 className="text-sm font-medium">Steps</h2>
					<ol className="divide-y rounded-lg border">
						{flow.definition.steps.map((step, index) => (
							<li key={step.id} className="p-3">
								<p className="text-sm font-medium break-words">
									{index + 1}. {stepName(step)}
								</p>
								<p className="truncate text-xs text-muted-foreground">
									{STEP_KINDS[step.kind].label} · {stepSummary(step, choices)}
								</p>
							</li>
						))}
					</ol>
				</section>
			)}
			<Runs runs={runs} flowId={flow.id} />
		</div>
	);
}

function Runs({ runs, flowId }: { runs: FlowRunEntry[]; flowId: string }) {
	const { slug } = useWorkspace();
	return (
		<section className="space-y-3">
			<h2 className="text-sm font-medium">Runs</h2>
			{runs.length === 0 ? (
				<p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
					It has not run yet.
				</p>
			) : (
				<ul className="divide-y rounded-lg border">
					{runs.map((run) => (
						<li key={run.id}>
							<Link
								to="/$workspace/flows/$flowId/runs/$runId"
								params={{ workspace: slug, flowId, runId: run.id }}
								className="flex items-center justify-between gap-4 p-3 text-sm hover:bg-accent/50"
							>
								<span className="min-w-0">
									<RelativeTime at={run.startedAt} className="block" />
									<span className="block truncate text-xs text-muted-foreground">
										Started by {run.startedByName}
									</span>
								</span>
								<FlowStateBadge state={run.state} />
							</Link>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function FlowActions({ data: { flow }, unsaved }: { data: FlowPage; unsaved: boolean }) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const navigate = useNavigate();
	const [presses] = useState(pressKeys);
	const [pending, setPending] = useState(false);
	const [asking, setAsking] = useState(false);

	async function turn() {
		setPending(true);
		try {
			await switchFlow({ data: { slug, flowId: flow.id, enabled: !flow.enabled } });
			await router.invalidate();
		} catch (failure) {
			toast.error(message(failure));
		} finally {
			setPending(false);
		}
	}

	async function start(input?: string) {
		const press = `${flow.id}:${input ?? ""}`;
		const runId = await startFlow({
			data: {
				slug,
				flowId: flow.id,
				pressKey: presses.keyOf(press),
				...(input !== undefined && { input }),
			},
		});
		presses.answered(press);
		await navigate({
			to: "/$workspace/flows/$flowId/runs/$runId",
			params: { workspace: slug, flowId: flow.id, runId },
		});
	}

	return (
		<div className="flex flex-wrap gap-2">
			<DeleteFlow slug={slug} flowId={flow.id} name={flow.name} />
			<Button size="sm" variant="outline" disabled={pending} onClick={turn}>
				{flow.enabled ? "Turn off" : "Turn on"}
			</Button>
			<Button
				size="sm"
				// A run is of the saved version, so what was changed since would be missed in it.
				disabled={pending || !flow.enabled || unsaved}
				title={!flow.enabled ? "Turn it on first" : unsaved ? "Save your changes first" : undefined}
				onClick={async () => {
					if (readsInput(flow.definition)) return setAsking(true);
					setPending(true);
					await start().catch((failure) => toast.error(message(failure)));
					setPending(false);
				}}
			>
				<Play />
				Start now
			</Button>
			{asking && <StartDialog onStart={start} onClose={() => setAsking(false)} />}
		</div>
	);
}

/** Asks what the run is given, for a flow whose steps read it. */
function StartDialog({
	onStart,
	onClose,
}: {
	onStart: (input: string) => Promise<void>;
	onClose: () => void;
}) {
	const [text, setText] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		setPending(true);
		setError(null);
		try {
			await onStart(inputJson(text));
		} catch (failure) {
			setError(message(failure));
			setPending(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle>Start this flow</DialogTitle>
					<DialogDescription>
						Its steps read what starts them. Write it here, as a text or as JSON.
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={onSubmit} className="space-y-4">
					<div className="space-y-2">
						<Label htmlFor="flow-input">What the run begins with</Label>
						<Textarea
							id="flow-input"
							rows={6}
							value={text}
							onChange={(event) => setText(event.target.value)}
							placeholder="Version 2.4: search is faster"
							required
						/>
					</div>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter className="gap-2">
						<Button type="button" variant="outline" onClick={onClose} disabled={pending}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending || !text.trim()}>
							Start
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** Where another service calls the flow. Its secret is shown once, when it is made. */
function Webhook({ data: { flow, starts }, url }: { data: FlowPage; url: string }) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const [secret, setSecret] = useState<string | null>(null);
	const [confirming, setConfirming] = useState(false);

	async function make() {
		try {
			const made = await replaceFlowSecret({ data: { slug, flowId: flow.id } });
			setSecret(made.secret);
			await router.invalidate();
		} catch (failure) {
			toast.error(message(failure));
		}
	}

	return (
		<section className="space-y-4 rounded-lg border p-4">
			<div className="space-y-1">
				<h2 className="text-sm font-medium">Webhook</h2>
				<p className="text-sm text-muted-foreground">
					{starts.hasSecret
						? "The service that starts this flow posts here and signs with the secret you gave it."
						: "Create a secret, then give the service this address and the secret. Nothing can start the flow from outside before that."}
				</p>
			</div>
			<CopyField id="flow-webhook-url" label="Address" value={url} />
			<Button
				size="sm"
				variant="outline"
				onClick={() => (starts.hasSecret ? setConfirming(true) : make())}
			>
				{starts.hasSecret ? "Replace the secret" : "Create a secret"}
			</Button>
			{confirming && (
				<ConfirmDialog
					title="Replace the secret?"
					confirmLabel="Replace"
					onConfirm={make}
					onClose={() => setConfirming(false)}
				>
					The old one stops working at once. Calls are refused until the service has the new one.
				</ConfirmDialog>
			)}
			{secret && (
				<Dialog open onOpenChange={(open) => !open && setSecret(null)}>
					<DialogContent className="max-w-lg">
						<DialogHeader>
							<DialogTitle>Copy the secret now</DialogTitle>
							<DialogDescription>
								Give it to the service that starts this flow. It is not shown again.
							</DialogDescription>
						</DialogHeader>
						<CopyField id="flow-webhook-secret" label="Secret" value={secret} />
						<DialogFooter>
							<Button onClick={() => setSecret(null)}>Done</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}
		</section>
	);
}
