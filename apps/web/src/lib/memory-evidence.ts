import type { Memory } from "@gateweave/agents-model";

import { httpUrl } from "#/lib/safe-url";

/**
 * What the Memory page shows of where a note came from: the words, and the link when there is one
 * to open. Null for a note with neither a source nor evidence. Only an http or https address
 * becomes a link; an agent's text that is one as a whole counts too, unless it was cut.
 */
export function shownEvidence(
	memory: Pick<Memory, "source" | "author">,
): { text: string; link: string | null } | null {
	const { label, url } = memory.source;
	if (url !== null) {
		const link = httpUrl(url);
		if (link !== null) {
			// An agent names no label, so the whole address says where the link goes.
			const bare = memory.author.kind === "agent" ? url : new URL(link).host;
			return { text: label ?? bare, link };
		}
	}
	if (label === null) return null;
	const whole = memory.author.kind === "agent" && !/\s|…$/.test(label);
	return { text: label, link: whole ? httpUrl(label) : null };
}
