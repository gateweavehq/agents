import { useCallback, useEffect, useId, useState } from "react";
import { DateTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { type CodeRead, type CodeReadsPage, getCodeReads } from "#/lib/code-reads";
import { formatBytes } from "#/lib/usage";

/** What one read came to, in words. */
export function outcomeText(read: Pick<CodeRead, "outcome" | "refusal">): string {
	if (read.outcome === "success") return "Read";
	if (read.outcome === "error") return "Failed";
	return read.refusal ? `Refused (${read.refusal})` : "Refused";
}

/** Who read it: a plain fallback once the account is gone, and a mark once they left. */
export function readerText(read: Pick<CodeRead, "reader" | "member">): string {
	if (read.reader === null) return "A former member";
	return read.member ? read.reader : `${read.reader} (former member)`;
}

const CELL = "border-b px-3 py-2 whitespace-nowrap";
const HEADINGS = ["Who", "Client", "Tool", "Pull request", "Commit", "Size", "Outcome", "Time"];

export function CodeReadsView({
	page,
	loading,
	failed,
	onMore,
	onRetry,
}: {
	/** The rows read so far; null before the first answer. */
	page: CodeReadsPage | null;
	loading: boolean;
	failed: boolean;
	onMore: () => void;
	onRetry: () => void;
}) {
	const id = useId();
	return (
		<section aria-labelledby={`${id}-heading`} className="space-y-3">
			<h2 id={`${id}-heading`} className="text-sm font-medium">
				MCP reads
			</h2>
			<p className="text-sm text-muted-foreground">
				Calls that read this repository over MCP in the last thirty days, newest first. No path or
				content is kept.
			</p>
			{page &&
				(page.reads.length === 0 ? (
					<p className="text-sm text-muted-foreground">Nobody has read it over MCP.</p>
				) : (
					<div className="max-w-full overflow-x-auto rounded-lg border">
						<table className="w-full border-collapse text-left text-sm">
							<thead className="bg-muted/60">
								<tr>
									{HEADINGS.map((heading) => (
										<th key={heading} scope="col" className={`${CELL} font-medium`}>
											{heading}
										</th>
									))}
								</tr>
							</thead>
							<tbody>
								{page.reads.map((read) => (
									<tr key={read.id}>
										<td className={CELL}>{readerText(read)}</td>
										<td className={CELL}>{read.client ?? "An unnamed client"}</td>
										<td className={`${CELL} font-mono text-xs`}>{read.tool}</td>
										<td className={CELL}>
											{read.pullRequest === null ? "–" : `#${read.pullRequest}`}
										</td>
										<td className={`${CELL} font-mono text-xs`}>
											{read.commit?.slice(0, 7) ?? "–"}
										</td>
										<td className={`${CELL} tabular-nums`}>{formatBytes(read.bytes)}</td>
										<td className={CELL}>{outcomeText(read)}</td>
										<td className={CELL}>
											<DateTime at={read.createdAt} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				))}
			{loading && (
				<p role="status" className="text-sm text-muted-foreground">
					Loading reads…
				</p>
			)}
			{failed && (
				<div role="alert" className="flex flex-wrap items-center justify-between gap-2">
					<p className="text-sm">The reads could not be loaded.</p>
					<Button variant="outline" size="sm" onClick={onRetry}>
						Retry
					</Button>
				</div>
			)}
			{page?.next && !loading && !failed && (
				<Button variant="outline" size="sm" onClick={onMore}>
					Older reads
				</Button>
			)}
		</section>
	);
}

/**
 * The reads of a repository over MCP, on its page (AGT-324). Rendered only for owners and admins
 * of a server that offers reading code over MCP; the server function checks both again.
 */
export function CodeReads({ slug, repositoryId }: { slug: string; repositoryId: string }) {
	const [page, setPage] = useState<CodeReadsPage | null>(null);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState(false);
	const [hidden, setHidden] = useState(false);

	/** Reads the newest page, or the one after `held`, which it then extends. */
	const load = useCallback(
		async (held: CodeReadsPage | null) => {
			setLoading(true);
			setFailed(false);
			try {
				const before = held?.next ?? undefined;
				const answer = await getCodeReads({ data: { slug, repositoryId, before } });
				if (!answer) setHidden(true);
				else setPage({ ...answer, reads: [...(held?.reads ?? []), ...answer.reads] });
			} catch {
				setFailed(true);
			} finally {
				setLoading(false);
			}
		},
		[slug, repositoryId],
	);

	useEffect(() => {
		void load(null);
	}, [load]);

	if (hidden) return null;
	return (
		<CodeReadsView
			page={page}
			loading={loading}
			failed={failed}
			onMore={() => load(page)}
			onRetry={() => load(page)}
		/>
	);
}
