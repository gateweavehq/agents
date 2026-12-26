import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import {
	Command,
	CommandEmpty,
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

/** How many entries of one group are shown. Typing more of a name brings the rest. */
const MAX_SHOWN = 8;

/**
 * The entries that hold every word typed, ignoring case. Those whose name begins with the text come
 * first; otherwise they keep their order.
 */
export function matching(entries: SearchEntry[], text: string): SearchEntry[] {
	const typed = text.trim().toLowerCase();
	if (typed === "") return entries;
	const words = typed.split(/\s+/);
	const found = entries.filter((entry) => {
		const fields = [entry.label, entry.hint ?? "", ...(entry.keywords ?? [])].map((field) =>
			field.toLowerCase(),
		);
		return words.every((word) => fields.some((field) => field.includes(word)));
	});
	const begins = (entry: SearchEntry) => entry.label.toLowerCase().startsWith(typed);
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
	const typed = text.trim();
	const shown = groups
		.filter((group) => typed !== "" || !group.whenTyped)
		.map((group) => ({ heading: group.heading, entries: matching(group.entries, typed) }));
	if (typed !== "" && forText) shown.push({ heading: "Search", entries: [forText(typed)] });

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="top-[15%] max-w-xl translate-y-0 overflow-hidden p-0 [&>button:last-child]:hidden">
				<DialogTitle className="sr-only">Search</DialogTitle>
				<DialogDescription className="sr-only">{description}</DialogDescription>
				{/* Without vim bindings, so Ctrl+K reaches the shortcut that closes the dialog. */}
				<Command shouldFilter={false} loop vimBindings={false}>
					<CommandInput
						value={text}
						onValueChange={setText}
						placeholder={placeholder}
						className="h-12"
					/>
					{/* Never past the window's end, so the last entry can be reached on a short one. */}
					<CommandList className="max-h-[min(24rem,50dvh)]">
						{typed !== "" && !note && <CommandEmpty>Nothing matches “{typed}”.</CommandEmpty>}
						{shown.map(({ heading, entries }) =>
							entries.length === 0 ? null : (
								<CommandGroup key={heading} heading={heading}>
									{(typed === "" ? entries : entries.slice(0, MAX_SHOWN)).map((entry) => (
										<CommandItem
											key={entry.id}
											value={entry.id}
											onSelect={() => {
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
									))}
									{typed !== "" && entries.length > MAX_SHOWN && (
										<p className="px-2 py-1.5 text-xs text-muted-foreground">
											{entries.length - MAX_SHOWN} more. Type more of the name.
										</p>
									)}
								</CommandGroup>
							),
						)}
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
