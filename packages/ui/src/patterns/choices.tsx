/**
 * What a person may want to say next. Choosing hands the whole text, as the button shows it, to
 * `onChoose` and does nothing else. Without it, on a page with nowhere to write, it is a list.
 */
export function Choices({
	title,
	options,
	onChoose,
}: {
	title?: string | undefined;
	options: string[];
	onChoose?: ((text: string) => void) | undefined;
}) {
	return (
		<section data-pattern="choices" className="space-y-2">
			{title && <h3 className="font-medium text-sm">{title}</h3>}
			<ul className={onChoose ? "flex flex-wrap gap-2" : "list-disc space-y-1 pl-5 text-sm"}>
				{options.map((option, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in order
					<li key={index} className="min-w-0 max-w-full">
						{onChoose ? (
							<button
								type="button"
								onClick={() => onChoose(option)}
								className="max-w-full cursor-pointer rounded-lg border px-3 py-2 text-left text-sm transition-colors [overflow-wrap:anywhere] hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								{option}
							</button>
						) : (
							option
						)}
					</li>
				))}
			</ul>
		</section>
	);
}
