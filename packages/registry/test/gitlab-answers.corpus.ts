/**
 * What GitLab could answer for a token's user, its projects, a branch and a tree page. Whether
 * zod's reads in src/gitlab/client.ts took each answer, and what they kept, was recorded on the
 * parent of the commit that added this file (AGT-391) in gitlab-answers.cases.json, in this order.
 * A refused answer reaches no person as zod's words: the registry says GitLab answered with
 * something it could not read.
 */

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const WRONG: readonly unknown[] = [null, undefined, 5, "", true, [], {}];

const goodUser = () => ({ username: "ada", name: "Ada Lovelace", id: 7, state: "active" });
const goodProject = () => ({
	id: 42,
	path: "app",
	path_with_namespace: "group/app",
	namespace: { full_path: "group", id: 3 },
	default_branch: "main",
	visibility: "private",
	archived: false,
	web_url: "https://gitlab.com/group/app",
});
const goodBranch = () => ({ name: "main", commit: { id: "0123456789abcdef", title: "x" } });
const goodEntry = () => ({
	id: "abc",
	name: "a.ts",
	type: "blob",
	path: "src/a.ts",
	mode: "100644",
});

export type GitLabAnswerCase = { read: "user" | "projects" | "branch" | "tree"; value: unknown };

/** A good answer, each field given each wrong value or left out, then other answers altogether. */
export function gitlabAnswerCases(): GitLabAnswerCase[] {
	const out: GitLabAnswerCase[] = [];
	const fields = <T extends Record<string, unknown>>(
		read: GitLabAnswerCase["read"],
		good: () => T,
		wrap: (value: unknown) => unknown,
		extra: Record<string, readonly unknown[]> = {},
	) => {
		out.push({ read, value: wrap(good()) });
		for (const key of Object.keys(good())) {
			for (const wrong of [...WRONG, ...(extra[key] ?? [])]) {
				out.push({ read, value: wrap({ ...good(), [key]: wrong }) });
			}
		}
		for (const whole of OTHER) out.push({ read, value: wrap(whole) });
		for (const whole of OTHER) out.push({ read, value: whole });
	};
	fields("user", goodUser, (value) => value, { name: ["Ada"] });
	fields("projects", goodProject, (value) => [value], {
		id: [1.5, -1, "42", Number.NaN],
		namespace: [{ full_path: 5 }, { full_path: "g" }],
		default_branch: ["dev"],
		visibility: ["public", "internal"],
		archived: [true, "false", 0],
	});
	out.push({ read: "projects", value: [] });
	out.push({
		read: "projects",
		value: [goodProject(), { ...goodProject(), id: 43, archived: true }],
	});
	out.push({ read: "projects", value: [goodProject(), { ...goodProject(), path: 5 }] });
	fields("branch", goodBranch, (value) => value, { commit: [{ id: 5 }, { id: "" }, { sha: "x" }] });
	fields("tree", goodEntry, (value) => [value], { type: ["tree", "commit"], mode: ["120000"] });
	out.push({ read: "tree", value: [] });
	out.push({ read: "tree", value: [goodEntry(), { ...goodEntry(), id: null }] });
	return out;
}
