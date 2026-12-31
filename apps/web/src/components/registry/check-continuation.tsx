import type { CheckContinuationSettings } from "@gateweave/agents-model";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import {
	draftOfSettings,
	GITHUB_ACTIONS_APP_ID,
	NOTHING_STARTS,
	settingsOfDraft,
} from "#/lib/check-continuation";

/**
 * A repository's opt-in to continue an agent's pull request after a failed check (AGT-221).
 * Every member sees it; owners and admins change it, and the server checks that again.
 */
export function CheckContinuation({
	settings,
	on,
	admin,
	onSave,
}: {
	settings: CheckContinuationSettings | null;
	/** Whether this deployment starts turns at all. */
	on: boolean;
	admin: boolean;
	onSave: (settings: CheckContinuationSettings) => Promise<void>;
}) {
	const id = useId();
	const [draft, setDraft] = useState(() => draftOfSettings(settings));
	const [pending, setPending] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		const made = settingsOfDraft(draft);
		if ("problem" in made) return setProblem(made.problem);
		setProblem(null);
		setPending(true);
		try {
			await onSave(made.settings);
			setDraft(draftOfSettings(made.settings));
			toast.success("Saved");
		} catch (error) {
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
				<form onSubmit={onSubmit} noValidate className="space-y-4">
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
					<Button type="submit" size="sm" disabled={pending}>
						Save
					</Button>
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
