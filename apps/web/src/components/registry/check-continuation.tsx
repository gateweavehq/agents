import type { CheckContinuationSettings } from "@gateweave/agents-model";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import {
	CHANGED_ELSEWHERE,
	type CheckDraft,
	draftOfSettings,
	GITHUB_ACTIONS_APP_ID,
	NOTHING_STARTS,
	settingsOfDraft,
} from "#/lib/check-continuation";

/** Whether two drafts would read the same in the form. */
const sameDraft = (a: CheckDraft, b: CheckDraft) => {
	const shown = ({ enabled, rows, maxTurns }: CheckDraft) =>
		JSON.stringify([enabled, rows.map((row) => [row.name, row.appId]), maxTurns]);
	return shown(a) === shown(b);
};

/**
 * A repository's opt-in to continue an agent's pull request after a failed check (AGT-221).
 * Every member sees it; owners and admins change it, and the server checks that again.
 */
export function CheckContinuation({
	settings,
	revision,
	on,
	admin,
	onSave,
}: {
	settings: CheckContinuationSettings | null;
	/** Changes with every save; null when nothing was saved. */
	revision: string | null;
	/** Whether this deployment starts turns at all. */
	on: boolean;
	admin: boolean;
	onSave: (settings: CheckContinuationSettings, revision: string | null) => Promise<void>;
}) {
	const id = useId();
	const saved = JSON.stringify([revision, settings]);
	const load = () => {
		const draft = draftOfSettings(settings);
		return { from: saved, revision, loaded: draft, draft };
	};
	const [form, setForm] = useState(load);
	const [pending, setPending] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const { draft } = form;
	const setDraft = (next: CheckDraft) => setForm((now) => ({ ...now, draft: next }));
	// Newer saved settings replace a form the person left as it was. What they changed stays.
	const stale = form.from !== saved;
	if (stale && (sameDraft(draft, form.loaded) || sameDraft(draft, draftOfSettings(settings))))
		setForm(load());

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		const made = settingsOfDraft(draft);
		if ("problem" in made) return setProblem(made.problem);
		setProblem(null);
		setPending(true);
		try {
			await onSave(made.settings, form.revision);
			setDraft(draftOfSettings(made.settings));
			toast.success("Saved");
		} catch (error) {
			// Refused as out of date: give up the edit, so that the saved settings take its place.
			if (error instanceof Error && error.message === CHANGED_ELSEWHERE)
				setForm((now) => ({ ...now, draft: now.loaded }));
			toast.error("Could not save", {
				description: error instanceof Error ? error.message : undefined,
			});
		} finally {
			setPending(false);
		}
	}

	const row = (key: string, change: { name?: string; appId?: string }) =>
		setDraft({
			...draft,
			rows: draft.rows.map((each) => (each.key === key ? { ...each, ...change } : each)),
		});

	return (
		<section aria-labelledby={`${id}-heading`} className="space-y-3">
			<h2 id={`${id}-heading`} className="text-sm font-medium">
				Turns after a failed check
			</h2>
			<p className="text-sm text-muted-foreground">
				When a named check fails on a pull request an agent opened here, the agent can get a turn in
				the same conversation to repair it, up to a limit for each pull request.
			</p>
			{!on && <p className="rounded-lg border p-3 text-sm">{NOTHING_STARTS}</p>}
			{admin ? (
				<form onSubmit={onSubmit} noValidate>
					{/* Locked as a whole: a change made during a save would be replaced by it. */}
					<fieldset disabled={pending} className="space-y-4">
						{form.revision !== revision && !pending && (
							<p role="status" className="rounded-lg border p-3 text-sm">
								Somebody else changed this setting. What you entered is still here, but it can no
								longer be saved: Save shows what is saved now.
							</p>
						)}
						<Label className="flex items-center gap-2">
							<Checkbox
								checked={draft.enabled}
								onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked === true })}
							/>
							Allow it for this repository
						</Label>
						<fieldset className="space-y-2">
							<legend className="text-sm font-medium">Checks that count</legend>
							<p className="text-xs text-muted-foreground">
								The check's name as GitHub shows it, and the ID of the app that runs it. GitHub
								Actions is {GITHUB_ACTIONS_APP_ID}.
							</p>
							{draft.rows.map((each, index) => (
								<div key={each.key} className="flex flex-wrap items-center gap-2">
									<Input
										aria-label={`Name of check ${index + 1}`}
										className="min-w-40 flex-1"
										maxLength={200}
										value={each.name}
										onChange={(event) => row(each.key, { name: event.target.value })}
									/>
									<Input
										aria-label={`App ID of check ${index + 1}`}
										className="w-28"
										inputMode="numeric"
										value={each.appId}
										onChange={(event) => row(each.key, { appId: event.target.value })}
									/>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										aria-label={`Remove check ${index + 1}`}
										onClick={() =>
											setDraft({ ...draft, rows: draft.rows.filter((other) => other !== each) })
										}
									>
										<Trash2 />
									</Button>
								</div>
							))}
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={draft.rows.length >= 20}
								onClick={() =>
									setDraft({
										...draft,
										rows: [
											...draft.rows,
											{ key: crypto.randomUUID(), name: "", appId: String(GITHUB_ACTIONS_APP_ID) },
										],
									})
								}
							>
								<Plus />
								Add a check
							</Button>
						</fieldset>
						<div className="space-y-1">
							<Label htmlFor={`${id}-turns`}>Turns per pull request (1 to 5)</Label>
							<Input
								id={`${id}-turns`}
								type="number"
								min={1}
								max={5}
								className="w-24"
								value={draft.maxTurns}
								onChange={(event) => setDraft({ ...draft, maxTurns: event.target.value })}
							/>
						</div>
						{problem && (
							<p role="alert" className="text-sm text-destructive">
								{problem}
							</p>
						)}
						<Button type="submit" size="sm">
							Save
						</Button>
					</fieldset>
				</form>
			) : (
				<div className="space-y-2 rounded-lg border p-3 text-sm">
					<p>
						{settings?.enabled
							? `Allowed, up to ${settings.maxTurnsPerPr} ${settings.maxTurnsPerPr === 1 ? "turn" : "turns"} for each pull request.`
							: "Not allowed for this repository."}
					</p>
					{settings && settings.checks.length > 0 && (
						<ul aria-label="Checks that count" className="list-inside list-disc">
							{settings.checks.map((check) => (
								<li key={`${check.appId}\0${check.name}`} className="break-all">
									{check.name}{" "}
									<span className="whitespace-nowrap text-muted-foreground">
										(app {check.appId})
									</span>
								</li>
							))}
						</ul>
					)}
					<p className="text-muted-foreground">Owners and admins can change this.</p>
				</div>
			)}
		</section>
	);
}
