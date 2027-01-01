import type { LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
	Command,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "#/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "#/components/ui/dialog";
import { MOD_LABEL } from "#/lib/hotkeys";

export interface SearchEntry {
	id: string;
	label: string;
	icon: LucideIcon;
	/** Tells two entries with the same name apart. Searched too. */
	hint?: string;
	/** Words that find the entry and are not shown. */
	keywords?: string[];
	run: () => void;
}

export interface SearchGroup {
	heading: string;
	entries: SearchEntry[];
	/** Shown only once something is typed: a list too long to begin with. */
	whenTyped?: boolean;
}

/** How many entries of one group are shown, until its last line is chosen, which shows the rest. */
const MAX_SHOWN = 8;

/** Without case and marks, so "istanbul" finds "İstanbul" and "cicek" finds "Çiçek". */
const fold = (text: string) =>
	text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ı", "i");

/**
 * The entries that hold every word typed, ignoring case and marks. Those whose name begins with the
 * text come first; otherwise they keep their order.
 */
export function matching(entries: SearchEntry[], text: string): SearchEntry[] {
	const typed = fold(text.trim());
	if (typed === "") return entries;
	const words = typed.split(/\s+/);
	const found = entries.filter((entry) => {
		const fields = [entry.label, entry.hint ?? "", ...(entry.keywords ?? [])].map(fold);
		return words.every((word) => fields.some((field) => field.includes(word)));
	});
	const begins = (entry: SearchEntry) => fold(entry.label).startsWith(typed);
	return [...found.filter(begins), ...found.filter((entry) => !begins(entry))];
}

/** Search on Ctrl K: goes to a page or a thing by its name, or starts something. */
export function SearchDialog({
	placeholder,
	description,
	groups,
	note,
	forText,
	onClose,
}: {
	placeholder: string;
	/** Said to a screen reader when the dialog opens. */
	description: string;
	groups: SearchGroup[];
	/** What to know about the list, such as that names are still loading. */
	note?: string;
	/** An entry made from the text itself, after all others. */
	forText?: (text: string) => SearchEntry;
	onClose: () => void;
}) {
	const [text, setText] = useState("");
	/** The headings of the groups shown whole. */
	const [whole, setWhole] = useState<string[]>([]);
	// Radix gives the focus back to a trigger, and this dialog has none.
	const [before] = useState(() => document.activeElement);
	const chosen = useRef(false);
	const typed = text.trim();
	const shown = groups
		.filter((group) => typed !== "" || !group.whenTyped)
		.map((group) => ({ heading: group.heading, entries: matching(group.entries, typed) }));
	if (typed !== "" && forText) shown.push({ heading: "Search", entries: [forText(typed)] });
	const nothing = typed !== "" && !note && shown.every(({ entries }) => entries.length === 0);

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				className="top-[15%] max-w-xl translate-y-0 overflow-hidden p-0 [&>button:last-child]:hidden"
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					if (!chosen.current && before instanceof HTMLElement && before.isConnected)
						before.focus();
				}}
			>
				<DialogTitle className="sr-only">Search</DialogTitle>
				<DialogDescription className="sr-only">{description}</DialogDescription>
				{/* Without vim bindings, so Ctrl+K reaches the shortcut that closes the dialog. */}
				<Command shouldFilter={false} loop vimBindings={false}>
					<CommandInput
						value={text}
						onValueChange={(next) => {
							setText(next);
							setWhole([]);
						}}
						placeholder={placeholder}
						className="h-12"
					/>
					{/* Here before its words are, so a screen reader hears them come. */}
					<p role="status" className={nothing ? "py-6 text-center text-sm" : "sr-only"}>
						{nothing && `Nothing matches “${typed}”.`}
					</p>
					{/* Never past the window's end, so the last entry can be reached on a short one. */}
					<CommandList className="max-h-[min(24rem,50dvh)]">
						{shown.map(({ heading, entries }) => {
							if (entries.length === 0) return null;
							const all = typed === "" || whole.includes(heading) || entries.length <= MAX_SHOWN;
							return (
								<CommandGroup key={heading} heading={heading}>
									{(all ? entries : entries.slice(0, MAX_SHOWN + 1)).map((entry, at) =>
										all || at < MAX_SHOWN ? (
											<CommandItem
												key={entry.id}
												value={entry.id}
												onSelect={() => {
													chosen.current = true;
													onClose();
													entry.run();
												}}
											>
												<entry.icon className="size-4 shrink-0 text-muted-foreground" />
												<span className="truncate">{entry.label}</span>
												{entry.hint && (
													<span className="ml-auto max-w-[45%] shrink-0 truncate pl-2 text-xs text-muted-foreground">
														{entry.hint}
													</span>
												)}
											</CommandItem>
										) : (
											// Has the key of the entry it becomes, so the keyboard stays on this line.
											<CommandItem
												key={entry.id}
												value={entry.id}
												className="text-xs text-muted-foreground"
												onSelect={() => setWhole([...whole, heading])}
											>
												Show {entries.length - MAX_SHOWN} more
											</CommandItem>
										),
									)}
								</CommandGroup>
							);
						})}
					</CommandList>
					{note && (
						<p role="status" className="border-t px-3 py-2 text-xs text-muted-foreground">
							{note}
						</p>
					)}
					<div className="hidden items-center justify-end gap-3 border-t px-3 py-2 text-xs text-muted-foreground sm:flex">
						<span>↑↓ to move</span>
						<span>Enter to select</span>
						<span>{MOD_LABEL} K to close</span>
					</div>
				</Command>
			</DialogContent>
		</Dialog>
	);
}
