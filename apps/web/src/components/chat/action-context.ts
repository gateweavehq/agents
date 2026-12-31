import { createContext } from "react";
import type { ChatAgent } from "#/lib/chat";

/** What a button in an agent's reply may be checked against: this workspace and its agents. */
export interface Actions {
	slug: string;
	agents: readonly ChatAgent[];
}

/** Null where a reply's buttons are not drawn. */
export const ActionContext = createContext<Actions | null>(null);
