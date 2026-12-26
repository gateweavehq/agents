import { TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger } from "../trace";

/** A piece of work and what it touched, closed until asked for. AI Elements' Task. */
export function Task({ title, items }: { title: string; items: string[] }) {
	return (
		<TraceCollapsible data-pattern="task">
			<TraceCollapsibleTrigger className="text-foreground text-sm">{title}</TraceCollapsibleTrigger>
			<TraceCollapsibleContent>
				<ul className="space-y-1 text-sm">
					{items.map((item, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in order
						<li key={index}>{item}</li>
					))}
				</ul>
			</TraceCollapsibleContent>
		</TraceCollapsible>
	);
}
