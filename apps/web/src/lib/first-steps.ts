/**
 * What a new workspace offers to do first (WEB-328), and how far each goal is. Every step is read
 * from what the workspace holds, so it ticks itself off, and unticks when the thing is gone.
 */
export interface FirstStepsFacts {
	/** Whether any model can answer here: the workspace has a key, or the server offers Workers AI. */
	hasModels: boolean;
	/** Whether it has an agent run by Gateweave. */
	hasAgent: boolean;
	/** Whether the caller has written to one. */
	hasChatted: boolean;
	hasRepository: boolean;
	/** Whether a repository's agent files have been read. */
	hasScanned: boolean;
	/** Whether an active trigger reviews pull requests; null where the server does not offer it. */
	hasReview: boolean | null;
}

export type GoalId = "chat" | "repositories" | "review";
export type StepId = "model" | "agent" | "chat" | "repository" | "scan" | "review";
export interface Goal {
	id: GoalId;
	steps: { id: StepId; done: boolean }[];
}

export function goalsOf(facts: FirstStepsFacts): Goal[] {
	const model = { id: "model" as const, done: facts.hasModels };
	const repository = { id: "repository" as const, done: facts.hasRepository };
	const goals: Goal[] = [
		{
			id: "chat",
			steps: [model, { id: "agent", done: facts.hasAgent }, { id: "chat", done: facts.hasChatted }],
		},
		{ id: "repositories", steps: [repository, { id: "scan", done: facts.hasScanned }] },
	];
	if (facts.hasReview !== null) {
		goals.push({
			id: "review",
			steps: [repository, model, { id: "review", done: facts.hasReview }],
		});
	}
	return goals;
}

export const isDone = (goal: Goal) => goal.steps.every((step) => step.done);

/** What the browser remembers: the goal someone opened, that they closed it, or that they hid all. */
export type Remembered = GoalId | "closed" | "hidden" | null;

/**
 * Whether the goals still show. A workspace that talks to agents and has its repositories is not new
 * any more, unless this person chose the review and has not finished it.
 */
export function goalsShow(goals: Goal[], remembered: Remembered): boolean {
	return goals.some((goal) => !isDone(goal) && (goal.id !== "review" || remembered === "review"));
}

/** The goal that stands open: the one chosen, or else the first one someone has begun. */
export function openGoal(goals: Goal[], remembered: Remembered): GoalId | null {
	if (remembered === "closed" || remembered === "hidden") return null;
	const chosen = goals.find((goal) => goal.id === remembered);
	const begun = goals.find((goal) => !isDone(goal) && goal.steps.some((step) => step.done));
	return (chosen ?? begun)?.id ?? null;
}
