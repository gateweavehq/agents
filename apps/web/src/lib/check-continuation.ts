/** What the settings part and a run say about turns after a failed check (AGT-221). */
import { type CheckContinuationSettings, checkContinuationSettings } from "@gateweave/agents-model";
import * as v from "valibot";

/** The App id GitHub Actions' check runs carry. */
export const GITHUB_ACTIONS_APP_ID = 15368;

export const NOTHING_STARTS =
	"Nothing is started yet: this deployment has turns after a failed check switched off. What is saved here waits until it is switched on.";

/** A save made from settings that are no longer the saved ones is refused with this. */
export const CHANGED_ELSEWHERE =
	"Somebody else changed this setting. Nothing was saved. The form now shows what is saved.";

export interface CheckRow {
	/** Only tells rows apart in the form. */
	key: string;
	name: string;
	appId: string;
}

export interface CheckDraft {
	enabled: boolean;
	rows: CheckRow[];
	maxTurns: string;
}

export function draftOfSettings(settings: CheckContinuationSettings | null): CheckDraft {
	return {
		enabled: settings?.enabled ?? false,
		rows: (settings?.checks ?? []).map((check) => ({
			key: crypto.randomUUID(),
			name: check.name,
			appId: String(check.appId),
		})),
		maxTurns: String(settings?.maxTurnsPerPr ?? 3),
	};
}

/** The settings the draft would save, or what is wrong with it. The server checks them again. */
export function settingsOfDraft(
	draft: CheckDraft,
): { settings: CheckContinuationSettings } | { problem: string } {
	// A row left empty is no check.
	const rows = draft.rows.filter((row) => row.name.trim() !== "");
	if (rows.length > 20) return { problem: "Name at most 20 checks." };
	if (rows.some((row) => !/^[1-9]\d*$/.test(row.appId.trim())))
		return { problem: "An app ID is a whole number above 0." };
	if (!/^[1-5]$/.test(draft.maxTurns.trim())) return { problem: "Turns per pull request: 1 to 5." };
	if (draft.enabled && rows.length === 0) return { problem: "Name at least one check." };
	const parsed = v.safeParse(checkContinuationSettings, {
		enabled: draft.enabled,
		// A check's name is kept as GitHub gives it: it is compared whole.
		checks: rows.map((row) => ({ appId: Number(row.appId.trim()), name: row.name })),
		maxTurnsPerPr: Number(draft.maxTurns),
	});
	return parsed.success
		? { settings: parsed.output }
		: { problem: "A check's name has 1 to 200 characters." };
}

/** The pull request a check failed on, built only from a well-formed `owner/name` and number. */
export function checkPullUrl(repository: string, number: number): string | null {
	const [owner = "", name = "", ...rest] = repository.split("/");
	const part = /^(?!\.{1,2}$)[\w.-]+$/;
	if (rest.length > 0 || !part.test(owner) || !part.test(name)) return null;
	return Number.isSafeInteger(number) && number > 0
		? `https://github.com/${owner}/${name}/pull/${number}`
		: null;
}
