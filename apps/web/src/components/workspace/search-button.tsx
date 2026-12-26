import { Search } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Button } from "#/components/ui/button";
import { Kbd } from "#/components/ui/kbd";
import { MOD_LABEL } from "#/lib/hotkeys";

const never = () => () => {};

/** The menu's way to the search, which also tells people the keys for it. */
export function SearchButton({ onClick, className }: { onClick: () => void; className: string }) {
	// The server cannot know the device, so a Mac's own sign comes once the script runs.
	const mod = useSyncExternalStore(
		never,
		() => MOD_LABEL,
		() => "Ctrl",
	);
	return (
		<button type="button" className={className} onClick={onClick}>
			<Search className="size-4" />
			Search
			<span className="ml-auto flex gap-0.5" aria-hidden="true">
				<Kbd>{mod}</Kbd>
				<Kbd>K</Kbd>
			</span>
		</button>
	);
}

/** The same on a phone, whose menu is closed most of the time. */
export function SearchIconButton({ onClick }: { onClick: () => void }) {
	return (
		<Button
			variant="ghost"
			size="icon"
			aria-label="Search"
			className="ml-auto shrink-0"
			onClick={onClick}
		>
			<Search />
		</Button>
	);
}
