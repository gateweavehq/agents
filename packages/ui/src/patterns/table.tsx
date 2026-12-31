/** Rows of plain text under column names. A wide one scrolls inside its own box. */
export function Table({
	title,
	columns,
	rows,
}: {
	title?: string | undefined;
	columns: string[];
	rows: string[][];
}) {
	return (
		<section data-pattern="table" className="min-w-0 space-y-2">
			{title && <h3 className="font-medium text-sm">{title}</h3>}
			{/* Focusable, so that the keyboard can scroll what does not fit. */}
			<section
				aria-label={title ?? "Table"}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must take focus
				tabIndex={0}
				className="max-w-full overflow-x-auto rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				<table className="w-full border-collapse text-left text-sm [overflow-wrap:normal]">
					<thead className="bg-muted/60">
						<tr>
							{columns.map((column, index) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in order
								<th key={index} scope="col" className="border-b px-3 py-1.5 font-medium">
									{column}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((row, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in order
							<tr key={index} className="border-b last:border-b-0">
								{row.map((cell, column) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in order
									<td key={column} className="px-3 py-1.5 align-top">
										{cell}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</section>
		</section>
	);
}
