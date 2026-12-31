import { maxLength, object, picklist, pipe, string } from "@gateweave/agents-model/schema";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import * as v from "valibot";

/** How a connection to Track ended without making anything, as the callback names it. */
export const trackConnectEntries = {
	trackConnect: v.optional(
		picklist(["denied", "failed", "unreadable", "expired", "busy", "unreachable"]),
	),
};
export const trackConnectSearch = object(trackConnectEntries);

/**
 * Track makes the agent member and its webhook when the person allows, before this server trades
 * the code. When the trade did not go through, they may still be there, and nothing here can
 * take them back: there is no undo token without an answer.
 */
const LEFT_IN_TRACK =
	"Nothing was made here, but Track may still hold the agent member and its webhook from this attempt: remove them in Track under Settings, Agents and Settings, Webhooks, then try again.";

const WORDS = {
	denied: "Nothing was made: you did not allow it in Track.",
	failed: "Track could not be connected. Nothing was made.",
	unreadable: `Track's answer could not be read. ${LEFT_IN_TRACK}`,
	expired: `Track did not accept the approval, perhaps because it took too long. ${LEFT_IN_TRACK}`,
	busy: `Track asked to wait a little. ${LEFT_IN_TRACK}`,
	unreachable: `Track could not be reached from this server. ${LEFT_IN_TRACK}`,
} as const;

/** Says once why a connection to Track made nothing, then takes the notice out of the address. */
export function useTrackConnectNotice(notice: keyof typeof WORDS | undefined) {
	const navigate = useNavigate();
	useEffect(() => {
		if (!notice) return;
		toast.message(WORDS[notice], { duration: 30_000 });
		void navigate({ to: ".", search: {}, replace: true });
	}, [notice, navigate]);
}

/**
 * What the callback sends the agent's page: what was connected, and the slug of Track's workspace.
 * Anyone can write an address, so no words from it are shown. The two names are no longer sent or
 * read; they stay in the schema for addresses that still carry them.
 */
const textUpTo = (most: number) => v.optional(pipe(string(), maxLength(most)));
export const trackConnectedSearch = object({
	trackConnected: v.optional(picklist(["work", "triage"])),
	workspaceName: textUpTo(200),
	workspaceSlug: textUpTo(100),
	agentName: textUpTo(200),
});

/**
 * The notice's words, fixed but for the agent's name and Track's host, both from what this server
 * holds. The link goes to the address of the Track the agent's own MCP server names, never to one
 * the page's address gives.
 */
export function trackConnectedMessage(
	{ trackConnected, workspaceSlug }: v.InferOutput<typeof trackConnectedSearch>,
	trackUrl: string | null,
	agentName: string | undefined,
): { text: string; link: string | null } {
	let connected = "Connected to Track.";
	let link: string | null = null;
	try {
		if (trackUrl) {
			const origin = new URL(trackUrl);
			connected = `Connected to Track on ${origin.host}.`;
			if (workspaceSlug && /^[a-z0-9-]+$/.test(workspaceSlug)) {
				link = `${origin.origin}/${workspaceSlug}`;
			}
		}
	} catch {}
	const next =
		trackConnected === "work"
			? `Assign an issue to ${agentName ?? "it"} in Track.`
			: "New issues in Track will be triaged.";
	return { text: `${connected} ${next}`, link };
}

/** Says once that Track is connected, with a link to the workspace there. */
export function useTrackConnectedNotice(
	search: v.InferOutput<typeof trackConnectedSearch>,
	trackUrl: string | null,
	agentName: string | undefined,
) {
	const navigate = useNavigate();
	const { trackConnected, workspaceSlug } = search;
	useEffect(() => {
		if (!trackConnected) return;
		const { text, link } = trackConnectedMessage(
			{ trackConnected, workspaceSlug },
			trackUrl,
			agentName,
		);
		toast.success(text, {
			duration: 20_000,
			...(link
				? {
						action: { label: "Open Track", onClick: () => window.open(link, "_blank", "noopener") },
					}
				: {}),
		});
		void navigate({ to: ".", search: {}, replace: true });
	}, [trackConnected, workspaceSlug, agentName, trackUrl, navigate]);
}
