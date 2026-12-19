/**
 * The order of the writes behind opening a repository's code and naming a reader (AGT-324), apart
 * from the server functions in `code-readers.ts` so it can be tested with stand-ins. Sharing
 * authority is checked for the installation that reaches the repository, and the registry is told
 * which one it was: it refuses the write if inventory moved the repository to another
 * installation in between, so nobody opens or shares through an installation they did not link.
 */

export const NOT_A_READER = "No such member or agent in this workspace";

const MEMBER_PREFIX = "member:";

/** What the repository looked like when the request began: who reaches it, and whether open. */
export interface ReadingSeen {
	installationId: string;
	openedAt: number | null;
}

/**
 * Opens a repository's code for someone with sharing authority over the installation that
 * reaches it. True when this opened it, false when it was open already.
 */
export async function openWithAuthority(steps: {
	reading: ReadingSeen;
	/** Throws unless the caller has sharing authority over this installation. */
	authorize: (installationId: string) => Promise<void>;
	/** The registry's open, which refuses another installation than this one. */
	open: (installationId: string) => Promise<{ repository: string } | null>;
}): Promise<boolean> {
	const { installationId, openedAt } = steps.reading;
	await steps.authorize(installationId);
	if (openedAt !== null) return false;
	if (!(await steps.open(installationId))) throw new Error("Repository not found");
	return true;
}

/**
 * Names a reader of an open repository for someone with sharing authority over the installation
 * that reaches it. A member is checked again after the grant: one removed while it was being
 * stored was forgotten before the grant landed, so their grants are forgotten here instead.
 */
export async function grantWithAuthority(steps: {
	reading: ReadingSeen;
	subject: string;
	authorize: (installationId: string) => Promise<void>;
	/** Throws `NOT_A_READER` unless the subject is a member or agent of the workspace now. */
	vouch: () => Promise<void>;
	/** The registry's grant, which refuses another installation than this one. */
	grant: (installationId: string) => Promise<{ grantId: string } | null>;
	/** Whether this membership row is still in the workspace. */
	memberPresent: (memberId: string) => Promise<boolean>;
	/** Forgets every grant of a subject whose membership is gone. */
	forget: (subject: string) => Promise<unknown>;
}): Promise<void> {
	const { installationId, openedAt } = steps.reading;
	await steps.authorize(installationId);
	if (openedAt === null) throw new Error("Open the repository's code first");
	await steps.vouch();
	if (!(await steps.grant(installationId))) throw new Error(NOT_A_READER);
	if (!steps.subject.startsWith(MEMBER_PREFIX)) return;
	if (await steps.memberPresent(steps.subject.slice(MEMBER_PREFIX.length))) return;
	await steps.forget(steps.subject);
	throw new Error(NOT_A_READER);
}
