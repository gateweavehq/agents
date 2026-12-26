/**
 * What owners and admins type to connect a GitLab (its address and a token), the name a connection
 * records, and the push events GitLab sends the registry. What zod's gitlabConnectionInput, the
 * registry's check of that name and its read of a push event made of each (their problems, or the
 * value kept; for a push event only whether it was read, and what) was recorded on the parent of
 * the commit that added this file (AGT-391) in gitlab.cases.json, in this order. The web form that
 * connects a GitLab reuses these.
 */

const EMOJI = "\u{1F600}";
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];

export const GITLAB_URLS: readonly unknown[] = [
	"https://gitlab.com",
	"https://gitlab.com/",
	"https://gitlab.com///",
	"  https://gitlab.com  ",
	"https://gitlab.example.com/gitlab",
	"https://gitlab.example.com/gitlab/",
	"https://gitlab.example.com:8443",
	"https://GitLab.Example.COM/Path",
	"HTTPS://gitlab.com",
	"https:gitlab.com",
	"https:/gitlab.com",
	"https:///gitlab.com",
	"https://gitlab.com/a b",
	"https://gitlab.com/a/../b",
	"https://gitlab.com\\path",
	"https://gitlab.com/\tpath",
	"https://gitlab.com/\npath",
	"https://xn--gitlab-9ua.com",
	"https://gitläb.com",
	"https://[::1]",
	"https://127.0.0.1",
	"https://localhost:3000",
	"http://gitlab.com",
	"http://localhost",
	"ftp://gitlab.com",
	"gitlab.com",
	"https://",
	"https://gitlab.com:99999",
	"https://user@gitlab.com",
	"https://user:token@gitlab.com",
	"https:/user@gitlab.com",
	"HTTPS://user@gitlab.com",
	"https://gitlab.com/@group",
	"http://user@gitlab.com",
	"https://gitlab.com?private_token=abc",
	"https://gitlab.com/?",
	"https://gitlab.com/#",
	"https://gitlab.com#top",
	"http://gitlab.com?x=1",
	"ftp://user@gitlab.com#y",
	"not a url ?",
	`https://gitlab.com/${"a".repeat(480)}`,
	`https://gitlab.com/${"a".repeat(481)}`,
	`https://gitlab.com/${"a".repeat(482)}`,
	` https://gitlab.com/${"a".repeat(481)} `,
	`https://gitlab.com/${"a".repeat(480)}?q`,
	`http://gitlab.com/${"a".repeat(490)}`,
	`https://gitlab.com/${EMOJI.repeat(240)}`,
	`https://gitlab.com/${EMOJI}`,
	"",
	" ",
	"\n",
	...OTHER,
];

export const GITLAB_TOKENS: readonly unknown[] = [
	"tok-abcdefgh",
	"tok-abcdefghijklmnopqrst",
	"abcdefgh",
	"abcdefg",
	"  tok-abcdefgh  ",
	"tok-abcdefgh\n",
	"  abcdefg  ",
	"tok-abc defgh",
	"tok-abc\u00a0defgh",
	"tok-abcdéfgh",
	`tok-abcdefgh${EMOJI}`,
	"tok-abc\u007fdefgh",
	"!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
	"a".repeat(500),
	"a".repeat(501),
	` ${"a".repeat(500)} `,
	`${"a".repeat(500)}${EMOJI}`,
	"é".repeat(8),
	"",
	" ",
	...OTHER,
];

export const CREATORS: readonly unknown[] = [
	"Yiğit",
	"someone@example.com",
	"  Ada  ",
	"",
	" ",
	"a".repeat(200),
	"a".repeat(201),
	` ${"a".repeat(200)} `,
	...OTHER,
];

const goodPush = () => ({
	object_kind: "push",
	ref: "refs/heads/main",
	after: "0123456789abcdef0123456789abcdef01234567",
	project: { id: 42, default_branch: "main" },
});

const own = (): unknown[] => [null, undefined, true, 5, "5", [], {}, Number.NaN];

/** Push events: a good one, each field changed or left out, and other values altogether. */
export function pushEvents(): unknown[] {
	const out: unknown[] = [goodPush()];
	out.push({ ...goodPush(), extra: "kept out", user_name: "Ada", commits: [] });
	out.push({ ...goodPush(), project: { ...goodPush().project, name: "app", web_url: "x" } });
	for (const object_kind of ["tag_push", "merge_request", "Push", "", 5, null, undefined]) {
		out.push({ ...goodPush(), object_kind });
	}
	for (const ref of ["refs/heads/dev", "", 5, null, undefined, ["refs/heads/main"]]) {
		out.push({ ...goodPush(), ref });
	}
	for (const after of ["0".repeat(40), "", 5, null, undefined]) {
		out.push({ ...goodPush(), after });
	}
	for (const id of [0, -1, 1.5, "42", Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
		out.push({ ...goodPush(), project: { ...goodPush().project, id } });
	}
	for (const default_branch of ["dev", "", 5, null, undefined]) {
		out.push({ ...goodPush(), project: { ...goodPush().project, default_branch } });
	}
	for (const project of [null, undefined, [], "x", 5, {}]) {
		out.push({ ...goodPush(), project });
	}
	out.push(...own());
	return out;
}

export type GitLabCase = {
	schema: "connection" | "creator" | "push";
	value: unknown;
};

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
export function gitlabCases(): GitLabCase[] {
	const out: GitLabCase[] = [];
	const connection = () => ({ baseUrl: "https://gitlab.com", token: "tok-abcdefgh" });
	out.push({ schema: "connection", value: connection() });
	for (const baseUrl of GITLAB_URLS) {
		out.push({ schema: "connection", value: { ...connection(), baseUrl } });
	}
	for (const token of GITLAB_TOKENS) {
		out.push({ schema: "connection", value: { ...connection(), token } });
	}
	out.push({ schema: "connection", value: { token: "tok-abcdefgh" } });
	out.push({ schema: "connection", value: { baseUrl: "https://gitlab.com" } });
	out.push({ schema: "connection", value: { ...connection(), extra: "kept out" } });
	out.push({ schema: "connection", value: { baseUrl: "http://a?b", token: "short" } });
	out.push({ schema: "connection", value: { baseUrl: 5, token: 5 } });
	for (const whole of own()) out.push({ schema: "connection", value: whole });
	for (const name of CREATORS) out.push({ schema: "creator", value: name });
	for (const event of pushEvents()) out.push({ schema: "push", value: event });
	return out;
}
