import { CHAT_CATALOG_NAMES, checkCall } from "@gateweave/ui/catalog";
import { type ReactNode, useContext } from "react";
import { ActionContext } from "./action-context";
import { actionPart } from "./action-part";
import { ChooseContext } from "./choose-context";

/** Most characters of a block that is read as a part. The largest table the catalog takes has 36,000 in its cells. */
const MAX_CHARACTERS = 50_000;

/**
 * A part an agent asked for in its reply, drawn from the catalog, or `fallback` when the block is
 * not one: still arriving, not JSON, a name or a key the catalog does not have. Loaded only when a
 * reply has such a block.
 */
export default function ChatPart({ source, fallback }: { source: string; fallback: ReactNode }) {
	const choose = useContext(ChooseContext);
	const actions = useContext(ActionContext);
	const checked = checkCall(read(source), {
		names: CHAT_CATALOG_NAMES,
		...(actions && { action: (props) => actionPart(props, actions) }),
		...(choose && { onChoose: choose }),
	});
	if (!checked.ok) return fallback;
	return (
		<figure className="min-w-0 max-w-full space-y-1">
			{checked.element}
			<figcaption className="text-muted-foreground text-xs">Written by the agent</figcaption>
		</figure>
	);
}

function read(source: string): unknown {
	if (source.length > MAX_CHARACTERS) return null;
	try {
		return JSON.parse(source);
	} catch {
		return null;
	}
}
