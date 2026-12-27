import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";

/** The file the example names, and what it should hold once the task is done. */
export const EXAMPLE_EXPECTED_PATH = "src/greeting.ts";
export const EXAMPLE_EXPECTED_RESULT = `export function greeting(name: string): string {
	return \`Hello, \${name}!\`;
}
`;

/**
 * What an evaluation is for, shown on a run's page while nothing is saved, with one expected
 * result to copy. Text only: it reads and writes nothing.
 */
export function EvaluationIntro() {
	async function copy() {
		try {
			await navigator.clipboard.writeText(EXAMPLE_EXPECTED_RESULT);
			toast.success("Example copied");
		} catch {
			toast.error("Could not copy; select it and copy it yourself");
		}
	}

	return (
		<div className="w-full space-y-3">
			<p className="text-sm text-muted-foreground">
				An evaluation keeps this run's task as a test that code checks: you name one file the task
				should change and upload what it should contain, and the check passes when the run's pull
				request holds exactly that. It tells you whether the task was done right without reading the
				change, and gives you a fixed task to compare models and instructions on.
			</p>
			<details className="rounded-md border text-sm">
				<summary className="cursor-pointer px-3 py-2 font-medium">Example expected result</summary>
				<div className="space-y-2 border-t px-3 py-3">
					<p className="text-muted-foreground">
						For a task such as “add a greeting function”, the file path is{" "}
						<code className="font-mono text-foreground">{EXAMPLE_EXPECTED_PATH}</code> and the
						expected result file holds:
					</p>
					<pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
						<code>{EXAMPLE_EXPECTED_RESULT}</code>
					</pre>
					<Button type="button" variant="outline" size="sm" onClick={copy}>
						<Copy aria-hidden="true" />
						Copy example
					</Button>
				</div>
			</details>
		</div>
	);
}
