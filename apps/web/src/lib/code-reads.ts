import {
	gtValue,
	integer,
	maxLength,
	minLength,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import { zodShapedValidator } from "./validator";

/**
 * Who read a repository's code over MCP (AGT-324), on the repository's page. For owners and admins
 * only, and behind the switch of the code tools themselves (`CODE_MCP`). Off in the demo.
 */

const id = pipe(string(), minLength(1), maxLength(64));

export const codeReadsInput = strictObject({
	slug: pipe(string(), minLength(1)),
	repositoryId: id,
	before: v.optional(strictObject({ createdAt: pipe(integer(), gtValue(0)), id })),
});

export interface CodeRead {
	id: string;
	createdAt: number;
	/** Null once the person's account is gone. */
	reader: string | null;
	/** Whether the reader is still a member of this workspace. */
	member: boolean;
	/** The MCP client's registered name, where it has one. */
	client: string | null;
	tool: string;
	pullRequest: number | null;
	commit: string | null;
	bytes: number;
	outcome: "success" | "error" | "refused";
	refusal: string | null;
}

/** The last row of a page: the next page starts after it. */
export interface CodeReadCursor {
	createdAt: number;
	id: string;
}

export interface CodeReadsPage {
	reads: CodeRead[];
	next: CodeReadCursor | null;
}

/**
 * A page of one repository's reads, the newest first. Null where there is nothing to show at all:
 * the switch is off, the demo, or no owner or admin of this workspace is asking.
 */
export const getCodeReads = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(codeReadsInput))
	.handler(async ({ data }): Promise<CodeReadsPage | null> => {
		const [{ env }, { demoEnabled }, { currentMember }, { isAdmin }] = await Promise.all([
			import("cloudflare:workers"),
			import("#/server/demo/mode"),
			import("#/server/access"),
			import("#/lib/roles"),
		]);
		if (env.CODE_MCP !== "1" || demoEnabled()) return null;
		const member = await currentMember(data.slug);
		if (!member || !isAdmin(member.membership.role)) return null;
		const [{ db }, { readCodeReadsPage }] = await Promise.all([
			import("#/server/auth"),
			import("#/server/code-reads"),
		]);
		// The workspace comes from the membership, never from the caller: another workspace's
		// repository id matches no row.
		return readCodeReadsPage(db, member.membership.workspaceId, data.repositoryId, data.before);
	});
