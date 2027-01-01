import type {
	WorkspaceImportPart,
	WorkspaceImportPlan,
	WorkspaceImportReport,
} from "@gateweave/agents-model";
import { WORKSPACE_IMPORT_PARTS } from "@gateweave/agents-model";
import { type FormEvent, useState } from "react";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";

/** What `/api/import/<workspace>` answers for a file it accepted. */
export interface ImportAnswer {
	ok: true;
	report: WorkspaceImportReport;
	plan: WorkspaceImportPlan;
	/** Records by type that stay in the file. */
	later: Record<string, number>;
	confirm: string;
	applied: boolean;
}

const PART_NAMES: Record<WorkspaceImportPart | "library", string> = {
	instructions: "Instructions and prompts",
	environmentSets: "Environment sets",
	mcpServers: "MCP servers",
	agents: "Agents",
	teams: "Teams",
	setups: "Setups",
	library: "Other library items",
};

/** Sends the file; without `confirm` nothing is written. Throws what can be shown to the person. */
async function send(slug: string, file: File, confirm?: string): Promise<ImportAnswer> {
	const query = confirm ? `?confirm=${confirm}` : "";
	const response = await fetch(`/api/import/${slug}${query}`, {
		method: "POST",
		headers: { "content-type": "application/x-ndjson" },
		body: file,
	}).catch(() => null);
	const body = (await response?.json().catch(() => null)) as
		| ImportAnswer
		| { ok: false; problem: { message: string } }
		| null
		| undefined;
	if (body?.ok) return body;
	throw new Error(body?.problem.message ?? "The file could not be sent. Try again.");
}

function Names({ title, items }: { title: string; items: { key: string; text: string }[] }) {
	if (items.length === 0) return null;
	return (
		<div className="space-y-1">
			<h4 className="text-sm font-medium">{title}</h4>
			<ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
				{items.map((item) => (
					<li key={item.key} className="break-words">
						{item.text}
					</li>
				))}
			</ul>
		</div>
	);
}

const keyed = (texts: string[]) => texts.map((text, at) => ({ key: `${at} ${text}`, text }));

/** What an import would do, or did, in the file's own names. */
export function ImportResult({ answer }: { answer: ImportAnswer }) {
	const { plan, later, applied } = answer;
	const made = WORKSPACE_IMPORT_PARTS.filter((part) => plan.create[part].length > 0);
	const heading =
		plan.state === "already"
			? "These records were already imported here"
			: applied
				? "Imported"
				: made.length > 0
					? "What would come in"
					: "Nothing in this file can be imported";
	return (
		<div className="space-y-4" aria-live="polite">
			<h3 className="text-sm font-semibold">{heading}</h3>
			{plan.state === "already" && (
				<p className="text-sm text-muted-foreground">
					This file, or an earlier export with some of the same records, was imported before.
					Nothing from this file is created.
				</p>
			)}
			{plan.state === "new" && made.length > 0 && (
				<p className="text-sm text-muted-foreground">
					Agents {applied ? "arrived" : "arrive"} paused. No secret and no value of an environment
					variable is taken from the file.
				</p>
			)}
			{made.map((part) => (
				<Names
					key={part}
					title={`${PART_NAMES[part]} (${plan.create[part].length})`}
					items={keyed(plan.create[part])}
				/>
			))}
			<Names
				title={applied ? "Not imported" : "Cannot be imported"}
				items={keyed(
					plan.cannot.map((each) => `${PART_NAMES[each.type]}: ${each.name}. ${each.why}.`),
				)}
			/>
			<Names
				title={applied ? "To set up again" : "To set up again afterwards"}
				items={keyed(
					plan.leftOff.map(
						(each) => `${PART_NAMES[each.type]}: ${each.name}: ${each.settings.join(", ")}`,
					),
				)}
			/>
			<Names
				title="Stays in the file"
				items={keyed(
					Object.entries(later).map(([type, count]) => `${type.replaceAll("_", " ")}: ${count}`),
				)}
			/>
		</div>
	);
}

/** Choose a file, read the dry run, confirm, read the result. */
export function WorkspaceImport({ slug, onImported }: { slug: string; onImported: () => void }) {
	const [file, setFile] = useState<File | null>(null);
	const [answer, setAnswer] = useState<ImportAnswer | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const [confirming, setConfirming] = useState(false);

	async function ask(chosen: File, confirm?: string) {
		setPending(true);
		setError(null);
		try {
			const next = await send(slug, chosen, confirm);
			setAnswer(next);
			if (next.applied) onImported();
		} catch (problem) {
			// What the dry run said may no longer hold, so it is run again.
			setAnswer(null);
			setError((problem as Error).message);
		} finally {
			setPending(false);
		}
	}

	function check(event: FormEvent) {
		event.preventDefault();
		if (file) void ask(file);
	}

	const canApply =
		answer !== null &&
		!answer.applied &&
		answer.plan.state === "new" &&
		WORKSPACE_IMPORT_PARTS.some((part) => answer.plan.create[part].length > 0);

	return (
		<div className="space-y-6">
			<form onSubmit={check} className="space-y-3">
				<div className="space-y-2">
					<Label htmlFor="import-file">Workspace file</Label>
					<Input
						id="import-file"
						type="file"
						accept=".jsonl,application/x-ndjson"
						disabled={pending}
						onChange={(event) => {
							setFile(event.target.files?.[0] ?? null);
							setAnswer(null);
							setError(null);
						}}
					/>
				</div>
				<Button type="submit" variant="outline" size="sm" disabled={!file || pending}>
					{pending ? "Working…" : "Check the file"}
				</Button>
			</form>
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			{answer && <ImportResult answer={answer} />}
			{canApply && (
				<Button size="sm" disabled={pending} onClick={() => setConfirming(true)}>
					Import
				</Button>
			)}
			{confirming && file && answer && (
				<ConfirmDialog
					title="Import this file?"
					confirmLabel="Import"
					onConfirm={() => ask(file, answer.confirm)}
					onClose={() => setConfirming(false)}
				>
					What the list shows is created in this workspace. A workspace takes one import, while it
					is still empty.
				</ConfirmDialog>
			)}
		</div>
	);
}
