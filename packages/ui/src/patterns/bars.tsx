// The same words on the server and in every browser. Whole numbers show every digit; of others, 15 digits hide
// binary fractions.
const whole = new Intl.NumberFormat("en-US");
const decimal = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 15 });

/** Numbers to compare, each with its name and, as text, its value. The bar only repeats it. */
export function Bars({
	title,
	bars,
}: {
	title?: string | undefined;
	bars: { label: string; value: number }[];
}) {
	const most = Math.max(0, ...bars.map((bar) => bar.value));
	return (
		<section data-pattern="bars" className="min-w-0 space-y-2 rounded-lg border p-3">
			{title && <h3 className="font-medium text-sm">{title}</h3>}
			{/* One set of columns for all rows, or the bars could not be compared. */}
			<ul className="grid grid-cols-[minmax(0,2fr)_minmax(2rem,3fr)_auto] gap-x-3 gap-y-1.5 text-sm">
				{bars.map((bar, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in order
					<li key={index} className="col-span-3 grid grid-cols-subgrid items-center">
						<span className="min-w-0">{bar.label}</span>
						<span aria-hidden="true" className="h-2 rounded-full bg-muted">
							<span
								className="block h-full rounded-full bg-primary"
								style={{ width: `${most > 0 ? (bar.value / most) * 100 : 0}%` }}
							/>
						</span>
						<span className="text-right tabular-nums">
							{(Number.isInteger(bar.value) ? whole : decimal).format(bar.value)}
						</span>
					</li>
				))}
			</ul>
		</section>
	);
}
