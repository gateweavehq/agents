/** A few numbers or short facts side by side, each with its name. */
export function Figures({
	title,
	figures,
}: {
	title?: string | undefined;
	figures: { label: string; value: string; note?: string | undefined }[];
}) {
	return (
		<section data-pattern="figures" className="space-y-2 rounded-lg border p-3">
			{title && <h3 className="font-medium text-sm">{title}</h3>}
			<dl className="grid grid-cols-[repeat(auto-fit,minmax(min(8rem,100%),1fr))] gap-3">
				{figures.map((figure, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in order
					<div key={index} className="min-w-0">
						<dt className="text-muted-foreground text-xs">{figure.label}</dt>
						<dd className="font-semibold text-lg tabular-nums leading-snug">{figure.value}</dd>
						{figure.note && <dd className="text-muted-foreground text-xs">{figure.note}</dd>}
					</div>
				))}
			</dl>
		</section>
	);
}
