/**
 * Pull requests from a conversation's sandbox. `open_pull_request` commits what the agent changed
 * in the repository, pushes the conversation's branch (`RunnerSandbox.push`), and opens a pull
 * request from it against the default branch, or pushes to the one the branch has open.
 *
 * When the repository has checks (`./checks.ts`), the tool runs them between the commit
 * and the push. A round that fails pushes and opens nothing, and the model reads what failed; the
 * third failed round of a run pushes the work anyway and opens the pull request as a draft. The
 * body then ends with a section the tool writes, which says what ran. A repository without checks
 * gets none of this: its pull requests are made as before.
 *
 * A call that is retried or replayed finds what the first one proposed in the
 * conversation's memory and returns it, so the checks do not run twice and a pull request the
 * branch's open one cannot stand in for is not made again.
 *
 * The push leaves through `SandboxOutbound`, which lets that one push through with a token that
 * writes, and only to the conversation's branch. The pull request is made here, in the Worker, with
 * a token that writes pull requests and only reads the code. The sandbox never holds either.
 */
import {
	branchCommit,
	changedFiles,
	convertPullRequestToDraft,
	type GitHubApp,
	GitHubError,
	openPullRequest,
	openPullRequestFrom,
	type PullRequest,
	pullRequest,
	readCommit,
	readTextAt,
	readTreeEntries,
	updatePullRequest,
} from "@gateweave/agents-github";
import {
	CHECK_LIMITS,
	PULL_REQUEST_TOOL,
	type PullRequestOracle,
	type PullRequestOutcome,
	SANDBOX_REPOSITORY_PATH,
	type SandboxRepository,
} from "@gateweave/agents-model";
import { maxLength, minLength, object, pipe, string } from "@gateweave/agents-model/schema";
import { type ToolSet, tool } from "ai";
import * as v from "valibot";
import {
	type CheckEditEvidence,
	type CheckRound,
	type CheckRunner,
	type ChecksSpent,
	checkPassed,
	checksDraftReason,
	checksSection,
	describeDraft,
	describeEdits,
	describeFailedRound,
	describeOutcome,
	editsDraftReason,
	editsSection,
	filesOnlyChecksSection,
	hasCheckEditWhy,
	pullRequestBody,
	reviewFlagged,
	runChecks,
} from "./checks";
import { failureForLogs } from "./models";
import { type OracleReview, reviewOracles } from "./oracles";
import { SANDBOX_SERVER } from "./sandbox-tools";
import { toolInput } from "./tool-schema";
import { type SummarizedFailure, traced } from "./tools";
import type { RunRecorder } from "./trace";

/** Who a sandbox's commits are by: the agent, at an address that takes no mail. */
export interface CommitAuthor {
	name: string;
	email: string;
}

export const COMMIT_EMAIL = "noreply@gateweave.com";

/**
 * How a push went: the commit the branch is at, and whether this push moved it there; or why there
 * was none, in words the model reads.
 */
export type PushResult = { head: string; pushed: boolean } | { error: string };

/** A sandbox that pushes the conversation's branch. `RunnerSandbox` is the real one. */
export interface PushPort {
	push(branch: string, message: string, author: CommitAuthor, model: string): Promise<PushResult>;
}

/** How a commit went: the commit the checkout is at, or why there is none to propose. */
export type CommitResult = { head: string } | { error: string };

/**
 * A sandbox that takes a push in two steps, with the repository's checks between them
 * (`./checks.ts`): the commit first, then that commit's push and no other's.
 */
export interface CheckPort extends CheckRunner {
	/** Commits every change, unless there is none, and says which commit the work is at. */
	commit(message: string, author: CommitAuthor, model: string): Promise<CommitResult>;
	/**
	 * Pushes `head` to `branch` and commits nothing: what a check, or anything else on the machine,
	 * changed since the commit stays out of the push.
	 */
	pushCommit(branch: string, head: string): Promise<PushResult>;
}

/** The pull request from a branch: the one it has open, updated, or a new one. */
export interface PullRequestPort {
	/** Only a write response can confirm the repository on both sides. */
	propose(
		input: {
			branch: string;
			title: string;
			body: string;
			/** Opens a new pull request as a draft. One that is open already stays as it is. */
			draft?: boolean;
		} & (
			| {
					/** With `draft`, an open pull request that is ready for review is made a draft too. */
					convert: true;
					/** The pushed head the conversion decision belongs to. */
					expectedHead: string;
			  }
			| { convert?: false; expectedHead?: never }
		),
	): Promise<PullRequest & { opened: boolean; repositoryId?: string }>;
	/**
	 * Which files the pushed branch changes that decide whether its checks pass (`./oracles.ts`),
	 * from GitHub's own comparison with the default branch. Left out, no review is made.
	 */
	review?(branch: string, expectedHead?: string): Promise<OracleReview>;
	/** Makes this exact head a draft when the live pull request is open and ready. */
	convertIfReady?(number: number, expectedHead: string): Promise<void>;
}

/** Pull requests made on GitHub with the workspace's GitHub App. */
export function gitHubPullRequests(app: GitHubApp, repository: SandboxRepository): PullRequestPort {
	const name = { owner: repository.owner, name: repository.name };
	// REST cannot make a pull request a draft; GraphQL can. The live read is the conversion's
	// exact-head contract: a branch that moved after its comparison is left as it is.
	const convertExact = async (token: string, number: number, expectedHead: string) => {
		const current = await pullRequest(token, name, number);
		if (
			!current?.nodeId ||
			current.state !== "open" ||
			current.draft !== false ||
			current.head !== expectedHead
		)
			return false;
		await convertPullRequestToDraft(token, current.nodeId);
		return true;
	};
	return {
		async propose(input) {
			const { branch, title, body, draft = false } = input;
			// GitHub lists only Pull requests for these calls, but refuses to open one with "not all
			// refs are readable" unless the token can also read the branches.
			const token = await app.repositoryToken(repository.installationId, repository.externalId, {
				contents: "read",
				pull_requests: "write",
			});
			const open = await openPullRequestFrom(token, name, branch);
			if (open) {
				// The exact-head contract covers the human-visible update too: a branch that moved
				// after its comparison does not have this comparison's check section put over it.
				if (input.convert && open.head !== input.expectedHead) return { ...open, opened: false };
				const updated = await updatePullRequest(token, name, open.number, { title, body });
				if (draft && input.convert && updated.draft !== true) {
					const converted = await convertExact(token, open.number, input.expectedHead);
					return { ...updated, ...(converted ? { draft: true } : {}), opened: false };
				}
				return { ...updated, opened: false };
			}
			const head = branch;
			const base = repository.defaultBranch;
			const made = await openPullRequest(token, name, {
				title,
				body,
				head,
				base,
				...(draft ? { draft: true } : {}),
			});
			return { ...made, opened: true };
		},
		async convertIfReady(number, expectedHead) {
			const token = await app.repositoryToken(repository.installationId, repository.externalId, {
				pull_requests: "write",
			});
			await convertExact(token, number, expectedHead);
		},
		async review(branch, expectedHead) {
			try {
				const token = await app.repositoryToken(repository.installationId, repository.externalId, {
					contents: "read",
				});
				const base = repository.defaultBranch;
				// The commit the branch is at now. The comparison and every read of the branch's
				// files are made at it, so a branch that moves meanwhile cannot split them.
				const head = await branchCommit(token, name, branch);
				if (head === null) return { unverified: "the branch is not on GitHub" };
				if (expectedHead !== undefined && head !== expectedHead) {
					return { unverified: "the branch moved after the push" };
				}
				const compared = await changedFiles(token, name, base, head);
				// A comparison at GitHub's limit may have left files out, and what it did not list
				// was not looked at.
				if (!compared.complete) {
					return { unverified: "the branch changes more files than GitHub's comparison lists" };
				}
				// A 404 is a file that is not there; a denied or failed read throws, and the review
				// says it could not tell rather than take the file for an empty one.
				return await reviewOracles(
					compared.files,
					(path, side) =>
						readTextAt(token, name, path, side === "base" ? compared.mergeBase : head),
					async () => {
						// One read of the base's whole tree, for the `package.json` files in it.
						const { tree } = await readCommit(token, name, compared.mergeBase);
						const found = await readTreeEntries(token, name, tree);
						return {
							paths: found.entries
								.map((entry) => entry.path)
								.filter((path) => path === "package.json" || path.endsWith("/package.json")),
							complete: !found.truncated,
						};
					},
				);
			} catch (error) {
				console.error("A branch's edits to its checks were not reviewed", failureForLogs(error));
				return { unverified: "GitHub's comparison could not be read" };
			}
		},
	};
}

/** The repository's checks, as `open_pull_request` reaches them. */
export interface ChecksOptions {
	/**
	 * The commands as the repository's settings hold them now. Asked at each call, and of the
	 * registry alone: never of the sandbox, the turn or the model.
	 */
	commands: () => Promise<string[]>;
	/** Where they run. Null in a turn that works on files without a sandbox, which runs none. */
	sandbox: CheckPort | null;
	/** The clock that times them; the tests'. */
	now?: () => number;
}

export interface PullRequestToolOptions {
	sandbox: PushPort;
	/** Left out, the tool is as it was before repositories had checks. */
	checks?: ChecksOptions;
	/** Checks the repository out first, when it is not yet; why it could not be, if it could not. */
	ready: () => Promise<string | null>;
	github: PullRequestPort;
	repository: SandboxRepository;
	branch: string;
	/** The run these tools serve: part of the memory's key, so a later run proposes afresh. */
	runId: string;
	agentName: string;
	model: string;
	/**
	 * Who the commit is by. Gateweave's own loop asks only when a push happens, since it may take a
	 * lookup; an engine turn knows it already, as the engine commits under the same identity.
	 */
	author: () => Promise<CommitAuthor>;
	/** Puts the pull request on the run. */
	record: (outcome: RecordedPullRequest) => Promise<void>;
	/** Keeps the trusted draft decision for the compared head, outside the editable description. */
	recordCheckEvidence?: (number: number, head: string, missingWhy: boolean) => Promise<void>;
	run: RunRecorder;
	/** Left out, every call proposes as if it were the first. */
	memory?: PullRequestMemory;
}

export type RecordedPullRequest = PullRequestOutcome & {
	repositoryExternalId?: string;
	/** What the review of the edits to the branch's checks found at `head`, where one was made. */
	oracle?: PullRequestOracle;
};

/** A remembered proposal: the words it was made with, and what it came to. */
export interface PullRequestMemoryEntry {
	title: string;
	body: string;
	/** Canonical evidence input, so the same words with other evidence are not replayed. */
	evidenceKey?: string;
	/** Trusted evidence still safe to write for this proposal; rewriting it is idempotent. */
	checkEvidence?: { number: number; head: string; missingWhy: boolean };
	/** The provider identity verified for this entry's outcome. */
	repositoryExternalId?: string;
	/** The oracle review of the entry's own head. */
	oracle?: PullRequestOracle;
	outcome: PullRequestOutcome;
}

/**
 * What a conversation's `open_pull_request` calls proposed, kept past the turn so a retried or
 * replayed call returns the first outcome instead of repeating the work.
 */
export interface PullRequestMemory {
	/** The proposal the latest call under this key recorded, if there was one. */
	recall(key: string): Promise<PullRequestMemoryEntry | null>;
	/** Records a call's proposal under its key. Only a call that proposed writes. */
	remember(key: string, entry: PullRequestMemoryEntry): Promise<void>;
}

/** The structured form of what the oracle review found; left out, like no edit, it proves none. */
function oracleOf(review: OracleReview | null): PullRequestOracle | undefined {
	if (review === null) return undefined;
	if ("unverified" in review) return "unverified";
	return review.edits.length > 0 ? "edits" : "clean";
}

/** `open_pull_request`, traced in `run` like the sandbox's other tools. */
export function pullRequestTools(options: PullRequestToolOptions): ToolSet {
	const {
		sandbox,
		checks,
		ready,
		github,
		repository,
		branch,
		runId,
		agentName,
		model,
		author,
		record,
		recordCheckEvidence,
		run,
		memory,
	} = options;
	const withoutMachine = checks !== undefined && !checks.sandbox;
	const name = `${repository.owner}/${repository.name}`;
	// The tools are made once for a turn, which is one run: what its calls spent adds up here.
	const spent: ChecksSpent = { failedRounds: 0, seconds: 0 };
	// The pull request this run has recorded, as it last recorded it.
	let known: PullRequestOutcome | null = null;
	/** Records an outcome on the run, and keeps it as the pull request the run knows. */
	const recorded = async (
		outcome: PullRequestOutcome,
		repositoryExternalId?: string,
		oracle?: PullRequestOracle,
	): Promise<void> => {
		await record({
			...outcome,
			...(repositoryExternalId === undefined ? {} : { repositoryExternalId }),
			...(oracle === undefined ? {} : { oracle }),
		});
		known = outcome;
	};
	/** Writes trusted evidence first, then restores the draft state a concurrent ready event missed. */
	const writeCheckEvidence = async (
		evidence: { number: number; head: string; missingWhy: boolean } | undefined,
	): Promise<void> => {
		if (!evidence || !recordCheckEvidence) return;
		await recordCheckEvidence(evidence.number, evidence.head, evidence.missingWhy);
	};
	/**
	 * A push that moved a pull request the run recorded already is kept on the run whatever else
	 * the call comes to, as a failed update of the pull request's words does not unmake the push.
	 * Left as it was, the run would end holding the first head, and its review would skip it.
	 */
	const keepHead = async (head: string): Promise<void> => {
		const before: PullRequestOutcome | null = known;
		if (before === null || before.head === head) return;
		try {
			// The previous response proved only its own head.
			await recorded({ ...before, head });
		} catch (error) {
			console.error("A pull request's new head was not recorded", failureForLogs(error));
		}
	};
	// One call at a time. A model can make two at once, which would commit, check and push over
	// each other in the one checkout, and each count the run's time for checks from the same start.
	let last: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
		const mine = last.then(work, work);
		last = mine.catch(() => {});
		return mine;
	};
	/**
	 * Commits, runs the checks on the commit, and pushes it. A round that fails throws before the
	 * push, until the run's last allowed failure, which pushes the work for a draft. The commit is
	 * the caller's: the memory is consulted between the two, so a retried call skips the checks.
	 */
	const checkAndPush = async (
		commands: string[],
		machine: CheckPort,
		committed: { head: string },
		signal: AbortSignal | undefined,
	): Promise<{ pushed: PushResult; round: CheckRound; head: string }> => {
		const round = await runChecks(commands, machine, committed.head, run, spent, {
			now: checks?.now,
			signal,
		});
		// Checks take minutes, and a turn stopped meanwhile proposes nothing once they end.
		signal?.throwIfAborted();
		// A round that could not be verified counts as a failed one: it is not a pass.
		if (round.status === "failed" || round.status === "unverified") {
			spent.failedRounds += 1;
			if (spent.failedRounds < CHECK_LIMITS.failedRounds) {
				throw new ChecksFailed(describeFailedRound(round, spent), round);
			}
		}
		return {
			pushed: await machine.pushCommit(branch, committed.head),
			round,
			head: committed.head,
		};
	};
	/**
	 * The memory's key for one head: the run and the branch it is on. The words stay out of it, in
	 * the entry: a later call at the same head with other words supersedes what an earlier one
	 * proposed, and only a call with the entry's own words replays it.
	 */
	const memoKey = (head: string): string => `gateweave:pull-request:${runId}:${branch}:${head}`;
	const keyForEvidence = (evidence: CheckEditEvidence | undefined): string =>
		evidence === undefined
			? ""
			: JSON.stringify({
					why: evidence.why ?? null,
					expectedEffect: evidence.expectedEffect ?? null,
					observedBefore: evidence.observedBefore ?? null,
				});
	const recall = async (
		head: string,
		title: string,
		body: string,
		evidenceKey: string,
	): Promise<PullRequestMemoryEntry | null> => {
		if (memory === undefined) return null;
		const entry = await memory.recall(memoKey(head));
		return entry !== null &&
			entry.title === title &&
			entry.body === body &&
			(entry.evidenceKey ?? "") === evidenceKey
			? entry
			: null;
	};
	/**
	 * `recall` for a head that was just pushed: the push is on GitHub whatever the lookup comes to,
	 * so a lookup that fails leaves the run holding the head it left, as a failed update does.
	 */
	const recallPushed = async (
		head: string,
		title: string,
		body: string,
		evidenceKey: string,
	): Promise<PullRequestMemoryEntry | null> => {
		try {
			return await recall(head, title, body, evidenceKey);
		} catch (error) {
			await keepHead(head);
			throw error;
		}
	};
	const replay = async (hit: PullRequestMemoryEntry, head: string): Promise<PullRequestOutcome> => {
		await writeCheckEvidence(hit.checkEvidence);
		const repositoryExternalId =
			hit.outcome.head === head &&
			hit.outcome.branch === branch &&
			hit.repositoryExternalId === repository.externalId
				? hit.repositoryExternalId
				: undefined;
		// The first call's recording may have failed. Reuse the proof tied to this response, if any.
		await recorded(
			hit.outcome,
			repositoryExternalId,
			hit.outcome.head === head ? hit.oracle : undefined,
		);
		return hit.outcome;
	};
	const open = tool({
		description: withoutMachine
			? `Proposes your work on ${name} as a pull request against ${repository.defaultBranch}. It commits every file you wrote, changed or deleted with the title as the message, pushes the branch ${branch}, and opens a pull request from it; called again, it pushes the new work and updates that pull request. You cannot run commands or the repository's checks here: say in the body what changed and that nothing was run.`
			: `Proposes your work on ${name} as a pull request against ${repository.defaultBranch}. It commits every change in ${SANDBOX_REPOSITORY_PATH} (git add --all) with the title as the message, pushes the branch ${branch}, and opens a pull request from it; called again, it pushes the new work and updates that pull request. To split the work into several commits, commit with git first. Run the project's checks before you call it. git push does not work in the sandbox: this is the only way to push.`,
		inputSchema: toolInput(
			object({
				title: pipe(
					string(),
					v.trim(),
					minLength(1),
					maxLength(250),
					v.description("The pull request's title, and the commit message if it commits"),
				),
				body: pipe(
					string(),
					maxLength(60_000),
					v.description("What changed and why, and how it was checked, in Markdown"),
				),
				checkEdits: v.pipe(
					v.optional(
						object({
							why: v.optional(
								pipe(
									string(),
									v.trim(),
									maxLength(2000),
									v.description(
										"Required when the work changes tests, CI, lint or type configuration, or check scripts: why they had to change",
									),
								),
							),
							expectedEffect: v.optional(
								pipe(
									string(),
									v.trim(),
									maxLength(1000),
									v.description("What effect those changes are expected to have on the checks"),
								),
							),
							observedBefore: v.optional(
								pipe(
									string(),
									v.trim(),
									maxLength(1000),
									v.description("What the checks did before those changes, when you ran them"),
								),
							),
						}),
					),
					v.description(
						"Evidence for edits to tests, CI, lint or type configuration, or check scripts. A flagged pull request without why, or one whose comparison cannot be verified, stays a draft.",
					),
				),
			}),
		),
		execute: ({ title, body, checkEdits }, { abortSignal }) =>
			inTurn(() => {
				// A call that waited its turn while the turn was stopped does not begin.
				abortSignal?.throwIfAborted();
				return propose(title, body, checkEdits, abortSignal);
			}),
	});
	const propose = async (
		title: string,
		body: string,
		checkEdits: CheckEditEvidence | undefined,
		abortSignal: AbortSignal | undefined,
	): Promise<PullRequestOutcome> => {
		const evidenceKey = keyForEvidence(checkEdits);
		const evidenceContext = { evidence: checkEdits, model };
		const problem = await ready();
		if (problem !== null) throw new Error(problem);
		const commands = checks ? await currentChecks(checks) : [];
		let pushed: PushResult;
		// What the tool adds to the body and to its answer; nothing when no checks are set.
		let section: string | null = null;
		let about: Pick<PullRequestOutcome, "checks" | "draft" | "note"> = {};
		// Why the pull request is a draft, made of the checks' status and the changed files only.
		const reasons: string[] = [];
		// How the section is written once the push has shown what the branch edits.
		let write: (review: OracleReview | null) => string | null = () => null;
		if (commands.length === 0) {
			pushed = await sandbox.push(branch, title, await author(), model);
			// A retry's push is a no-op: the commit is there, so only the proposal is skipped.
			if (!("error" in pushed)) {
				const hit = await recallPushed(pushed.head, title, body, evidenceKey);
				if (hit !== null) return replay(hit, pushed.head);
			}
			if (checks && !checks.sandbox) {
				write = (review) =>
					filesOnlyChecksSection(review, {
						...evidenceContext,
						after: "not run; the agent worked without a machine",
					});
				about = { checks: "not run", draft: false };
			}
		} else if (!checks?.sandbox) {
			pushed = await sandbox.push(branch, title, await author(), model);
			if (!("error" in pushed)) {
				const hit = await recallPushed(pushed.head, title, body, evidenceKey);
				if (hit !== null) return replay(hit, pushed.head);
			}
			write = (review) =>
				filesOnlyChecksSection(review, {
					...evidenceContext,
					after: "not run; the agent worked without a machine",
				});
			about = { checks: "not run", draft: false };
		} else {
			const machine = checks.sandbox;
			const committed = await machine.commit(title, await author(), model);
			if ("error" in committed) throw new Error(committed.error);
			const hit = await recall(committed.head, title, body, evidenceKey);
			if (hit !== null) {
				// The branch may have moved on since the first call (a later proposal pushed a
				// descendant, and the checkout came back): push again, so a head it does not have
				// is refused as it would be without the memory. For a true retry the push is a
				// no-op.
				const pushedAgain = await machine.pushCommit(branch, committed.head);
				if ("error" in pushedAgain) throw new Error(pushedAgain.error);
				return replay(hit, pushedAgain.head);
			}
			const checked = await checkAndPush(commands, machine, committed, abortSignal);
			pushed = checked.pushed;
			const { status } = checked.round;
			const draft = status !== "passed";
			write = (review) =>
				checksSection(checked.round, checked.head, draft, review, evidenceContext);
			about = {
				checks: status === "not-run" ? "not run" : status,
				draft,
				...(draft ? { note: describeDraft(checked.round) } : {}),
			};
			const why = draft ? checksDraftReason(checked.round) : null;
			if (why !== null) reasons.push(why);
		}
		if ("error" in pushed) throw new Error(pushed.error);
		const pushedHead = pushed.head;
		try {
			// After the push, so the branch is on GitHub to be compared. A branch that edits what its
			// checks rely on is a draft, whether or not the repository has checks.
			const review = (await github.review?.(branch, pushed.head)) ?? null;
			// The review is many requests long: a turn stopped meanwhile creates, updates or converts nothing.
			abortSignal?.throwIfAborted();
			section =
				write(review) ?? (commands.length === 0 ? editsSection(review, evidenceContext) : null);
			if (reviewFlagged(review)) {
				const edits = describeEdits(review);
				const editsWhy = editsDraftReason(review);
				if (editsWhy !== null) reasons.push(editsWhy);
				about = {
					...about,
					draft: true,
					...(edits === null ? {} : { note: [about.note, edits].filter(Boolean).join("\n\n") }),
				};
			}
			const mustConvert = reviewFlagged(review);
			// The model's own copy of the section goes whether checks are set or not: the heading is
			// the tool's, and a reader takes what stands under it as the tool's word.
			const written = pullRequestBody(body, section, agentName);
			const conversion:
				| { convert: true; expectedHead: string }
				| { convert?: false; expectedHead?: never } = mustConvert
				? { convert: true, expectedHead: pushed.head }
				: {};
			const proposal: Parameters<PullRequestPort["propose"]>[0] = {
				branch,
				title,
				body: written,
				...(about.draft ? { draft: true } : {}),
				// Every flagged edit makes an open pull request a draft again; the why only
				// decides whether a person may then mark it ready without being converted back.
				...conversion,
			};
			let made: Awaited<ReturnType<PullRequestPort["propose"]>>;
			try {
				made = await github.propose(proposal);
			} catch (error) {
				console.error("A pull request was not made", failureForLogs(error));
				throw new Error(describeGitHubFailure(error, name, branch));
			}
			const outcome: PullRequestOutcome = {
				repository: name,
				number: made.number,
				url: made.url,
				opened: made.opened,
				title: made.title,
				branch: made.headRef,
				state: made.state,
				additions: made.additions,
				deletions: made.deletions,
				changedFiles: made.changedFiles,
				head: pushed.head,
				...about,
				// GitHub's word on whether it is a draft, which an open pull request keeps when it
				// was not converted, and not what the tool meant it to be.
				...(made.draft === undefined ? {} : { draft: made.draft }),
				...((made.draft ?? about.draft) === true && reasons.length > 0
					? { draftReason: reasons.join(" ").slice(0, 2000) }
					: {}),
			};
			const repositoryExternalId =
				made.repositoryId === repository.externalId &&
				made.head === pushedHead &&
				made.headRef === branch
					? made.repositoryId
					: undefined;
			// The review was made at the pushed commit: it says nothing of any other head.
			const oracle = oracleOf(review);
			await recorded(outcome, repositoryExternalId, oracle);
			const checkEvidence =
				recordCheckEvidence &&
				made.head === pushed.head &&
				review !== null &&
				("edits" in review || "unverified" in review)
					? {
							number: made.number,
							head: pushed.head,
							missingWhy: "unverified" in review || !hasCheckEditWhy(review, checkEdits),
						}
					: undefined;
			// Remember the pending evidence before writing it: a retry can finish it even when the
			// first answer never reached the model.
			await memory?.remember(memoKey(pushedHead), {
				title,
				body,
				evidenceKey,
				outcome,
				checkEvidence,
				oracle,
				...(repositoryExternalId === undefined ? {} : { repositoryExternalId }),
			});
			try {
				await writeCheckEvidence(checkEvidence);
			} catch (error) {
				console.error("A pull request's check evidence was not recorded", failureForLogs(error));
				const note = "The pull request is on GitHub. Retry this call to record its check evidence.";
				return { ...outcome, note: [outcome.note, note].filter(Boolean).join("\n\n") };
			}
			return outcome;
		} catch (error) {
			// The push is on GitHub whatever came of the rest: the run keeps the head it left.
			await keepHead(pushedHead);
			throw error;
		}
	};
	return {
		[PULL_REQUEST_TOOL]: traced(open, SANDBOX_SERVER, PULL_REQUEST_TOOL, run, {
			showErrors: true,
			contentFields: ["title", "body"],
		}),
	};
}

/**
 * A round of checks that did not pass, and so opened nothing. Its message is the model's: it has
 * the end of the failed command's output. The trace gets `summary`, which has none of it.
 */
export class ChecksFailed extends Error implements SummarizedFailure {
	readonly summary: string;

	constructor(message: string, round: CheckRound) {
		super(message);
		this.name = "ChecksFailed";
		const failed = round.results.find((result) => !checkPassed(result));
		// No file's name and no reason in git's words: those are for the model.
		const why =
			round.changed !== undefined
				? ". A check changed the repository's files, so they would not all have run on the commit"
				: round.unverified !== undefined
					? ". Whether they ran on the commit could not be told"
					: failed
						? `. Check ${round.results.indexOf(failed) + 1}: ${describeOutcome(failed.outcome)}`
						: "";
		this.summary = `The repository's checks did not pass, so nothing was pushed${why}`;
	}
}

/**
 * The repository's checks as they are set now. When the registry cannot say, the tool opens
 * nothing: a pull request that skipped its checks because a read failed would look like one
 * whose repository has none.
 */
async function currentChecks(checks: ChecksOptions): Promise<string[]> {
	try {
		return await checks.commands();
	} catch (error) {
		console.error("A repository's checks were not read", failureForLogs(error));
		throw new Error(
			"The repository's checks could not be read, so nothing was pushed and no pull request was opened. Try again.",
		);
	}
}

/** Why GitHub made no pull request, in words the model reads; the work is pushed either way. */
function describeGitHubFailure(error: unknown, name: string, branch: string): string {
	const pushed = `${branch} is pushed, but`;
	if (!(error instanceof GitHubError)) {
		return `${pushed} GitHub could not be reached to open the pull request. Try again.`;
	}
	switch (error.status) {
		case 401:
		case 403:
			return `${pushed} the workspace's GitHub App may not open pull requests on ${name}. An owner or admin can give it the Pull requests permission.`;
		case 404:
			return `${pushed} the workspace's GitHub App no longer reaches ${name}.`;
		case 422:
			return `${pushed} GitHub refused the pull request: ${error.message}`;
		default:
			return `${pushed} GitHub did not open the pull request (it answered ${error.status}). Try again.`;
	}
}
