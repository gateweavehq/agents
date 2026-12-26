import { Link } from "@tanstack/react-router";
import {
	ChevronDown,
	Circle,
	CircleCheck,
	FolderGit2,
	type LucideIcon,
	MessagesSquare,
	ScanSearch,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Button } from "#/components/ui/button";
import {
	type FirstStepsFacts,
	type Goal,
	type GoalId,
	goalsOf,
	goalsShow,
	isDone,
	openGoal,
	type Remembered,
	type StepId,
} from "#/lib/first-steps";
import { cn } from "#/lib/utils";

const GOALS: Record<GoalId, { icon: LucideIcon; title: string; description: string }> = {
	chat: {
		icon: MessagesSquare,
		title: "Talk to an agent",
		description: "Ask it something in Chat. This needs no repository.",
	},
	repositories: {
		icon: FolderGit2,
		title: "See how my repositories are set up",
		description: "Find the agent files in each one: AGENTS.md, CLAUDE.md, skills, MCP servers.",
	},
	review: {
		icon: ScanSearch,
		title: "Have pull requests reviewed",
		description: "An agent reads each pull request your agents open, as a second reader.",
	},
};

const STEPS: Record<StepId, { title: string; description: string; admin: boolean }> = {
	model: {
		title: "Choose a model",
		description:
			"A key for Anthropic, OpenAI or Google, or Workers AI where this server offers it.",
		admin: true,
	},
	agent: {
		title: "Define an agent",
		description: "Give it a name, a model and instructions.",
		admin: true,
	},
	chat: {
		title: "Write to it",
		description: "Start a conversation in Chat and send a message.",
		admin: false,
	},
	repository: {
		title: "Connect a repository",
		description: "Connect GitHub or GitLab and choose what Gateweave may read.",
		admin: true,
	},
	scan: {
		title: "Gateweave reads its agent files",
		description: "This happens by itself, and again on every push to the default branch.",
		admin: false,
	},
	review: {
		title: "Turn on the review",
		description: "Choose the repository and the model that reads its pull requests.",
		admin: true,
	},
};

/**
 * The first steps of a new workspace, on its overview: the person picks a goal, and its next step
 * is one press away. Which goal is open, or that all are hidden, stays in this browser.
 */
export function FirstSteps({
	slug,
	admin,
	facts,
}: {
	slug: string;
	admin: boolean;
	facts: FirstStepsFacts;
}) {
	const [remembered, remember] = useRemembered(slug);
	const heading = useId();
	const goals = goalsOf(facts);
	if (!goalsShow(goals, remembered)) return null;
	if (remembered === "hidden") {
		return (
			<Button variant="outline" size="sm" onClick={() => remember("closed")}>
				Show first steps
			</Button>
		);
	}
	const open = openGoal(goals, remembered);

	return (
		<section aria-labelledby={heading} className="space-y-3">
			<div className="flex items-center justify-between gap-4">
				<h2 id={heading} className="text-base font-medium">
					What do you want to do first?
				</h2>
				<Button variant="ghost" size="sm" onClick={() => remember("hidden")}>
					Hide
				</Button>
			</div>
			<ul className="divide-y rounded-lg border">
				{goals.map((goal) => (
					<li key={goal.id}>
						<GoalRow
							goal={goal}
							open={goal.id === open}
							onToggle={() => remember(goal.id === open ? "closed" : goal.id)}
							slug={slug}
							admin={admin}
						/>
					</li>
				))}
			</ul>
		</section>
	);
}

function GoalRow({
	goal,
	open,
	onToggle,
	slug,
	admin,
}: {
	goal: Goal;
	open: boolean;
	onToggle: () => void;
	slug: string;
	admin: boolean;
}) {
	const { icon: Icon, title, description } = GOALS[goal.id];
	const steps = useId();
	const done = goal.steps.filter((step) => step.done).length;
	const next = goal.steps.find((step) => !step.done);

	return (
		<>
			<button
				type="button"
				aria-expanded={open}
				aria-controls={open ? steps : undefined}
				onClick={onToggle}
				className="flex w-full cursor-pointer items-start gap-3 rounded-lg p-4 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
			>
				<Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
				<span className="min-w-0 flex-1 space-y-1">
					<span className="block text-sm font-medium">{title}</span>
					<span className="block text-sm text-muted-foreground">{description}</span>
				</span>
				<span className="shrink-0 text-xs leading-5 text-muted-foreground tabular-nums">
					{isDone(goal) ? "Done" : `${done} of ${goal.steps.length} done`}
				</span>
				<ChevronDown
					aria-hidden="true"
					className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground", open && "rotate-180")}
				/>
			</button>
			{open && (
				<ol id={steps} className="space-y-4 px-4 pt-1 pb-4 sm:pl-11">
					{goal.steps.map((step) => {
						const { title: name, description: detail, admin: needsAdmin } = STEPS[step.id];
						const Mark = step.done ? CircleCheck : Circle;
						return (
							<li key={step.id} className="flex items-start gap-3">
								<Mark
									aria-hidden="true"
									className={cn(
										"mt-0.5 size-4 shrink-0",
										step.done ? "text-emerald-600 dark:text-emerald-500" : "text-muted-foreground",
									)}
								/>
								<div className="min-w-0 space-y-1">
									<p className="text-sm font-medium">
										{name}
										{step.done && <span className="sr-only"> (done)</span>}
									</p>
									{!step.done && (
										<p className="text-sm text-muted-foreground">
											{detail}
											{needsAdmin && !admin && " An owner or admin does this step."}
										</p>
									)}
									{step === next && (!needsAdmin || admin) && (
										<StepActions step={step.id} slug={slug} />
									)}
								</div>
							</li>
						);
					})}
				</ol>
			)}
		</>
	);
}

/** What opens a step: the page it is done on, and its dialog where there is one. */
function StepActions({ step, slug }: { step: StepId; slug: string }) {
	const params = { workspace: slug };
	const links: Record<StepId, ReactNode> = {
		model: (
			<Button asChild size="sm">
				<Link to="/$workspace/settings/models" params={params}>
					Choose a model
				</Link>
			</Button>
		),
		agent: (
			<Button asChild size="sm">
				<Link to="/$workspace/agents" params={params} search={{ open: "agent" }}>
					Define an agent
				</Link>
			</Button>
		),
		chat: (
			<Button asChild size="sm">
				<Link to="/$workspace/chat" params={params}>
					Open Chat
				</Link>
			</Button>
		),
		repository: (
			<>
				<Button asChild size="sm">
					<Link to="/$workspace/settings/github" params={params}>
						Connect GitHub
					</Link>
				</Button>
				<Button asChild size="sm" variant="outline">
					<Link to="/$workspace/settings/gitlab" params={params}>
						Connect GitLab
					</Link>
				</Button>
			</>
		),
		scan: null,
		review: (
			<Button asChild size="sm">
				<Link to="/$workspace/agents" params={params} search={{ open: "review" }}>
					Turn on the review
				</Link>
			</Button>
		),
	};
	return links[step] && <div className="flex flex-wrap gap-2 pt-1">{links[step]}</div>;
}

const REMEMBERED: readonly unknown[] = ["chat", "repositories", "review", "closed", "hidden"];

/** Read after the first render, which has to match the server's. A browser may refuse the storage. */
function useRemembered(slug: string): [Remembered, (value: Remembered & string) => void] {
	const key = `agents:first-steps:${slug}`;
	const [value, setValue] = useState<Remembered>(null);
	useEffect(() => {
		try {
			const stored = localStorage.getItem(key);
			setValue(REMEMBERED.includes(stored) ? (stored as Remembered) : null);
		} catch {
			// Nothing is remembered, and the steps still work.
		}
	}, [key]);
	return [
		value,
		(next) => {
			setValue(next);
			try {
				localStorage.setItem(key, next);
			} catch {
				// As above.
			}
		},
	];
}
