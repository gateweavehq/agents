import type { SandboxOffer } from "@gateweave/agents-model";

/**
 * What the agent page tells a person about a conversation's sandbox. The minutes come from the
 * server (`sandboxIdleMinutes`, read by getProviderKeys), never hard-coded: a deployment sets
 * SANDBOX_IDLE_MINUTES, and the default is five.
 */
export function sandboxOfferedCopy(idleMinutes: number): string {
	return `Each conversation has a Linux machine of its own, where the agent runs commands and edits files. It can download packages, and reach nothing else. It stops after ${idleMinutes} minutes without use, and its files go with it.`;
}

/**
 * What Settings › Models says of how long a sandbox counts toward the workspace's time, with the
 * same server minutes as the agent page.
 */
export function sandboxCountsCopy(idleMinutes: number): string {
	return `A sandbox counts from a turn until ${idleMinutes} minutes after its conversation's last.`;
}

/** What the agent page says of the server's sandbox offer, in the server's words. */
export function sandboxCopy(offer: SandboxOffer, idleMinutes: number): string {
	return {
		offered: sandboxOfferedCopy(idleMinutes),
		"by-invitation":
			"The agent has a sandbox, but this server runs them only for the workspaces it invites, so it cannot answer. Whoever runs the server can invite this workspace.",
		none: "The agent has a sandbox, but this server runs none, so it cannot answer. Whoever runs the server can turn sandboxes on.",
	}[offer];
}
