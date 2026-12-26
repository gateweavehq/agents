/** Names, renames, what a changed password returns, and the external workspace choice. */

const OTHER: unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const NAMES: unknown[] = [
	"Ada",
	"  Ada Lovelace  ",
	"",
	"   ",
	"\t\n",
	"a".repeat(100),
	` ${"a".repeat(100)} `,
	"a".repeat(101),
	"\u{1F600}".repeat(50),
	"\u{1F600}".repeat(51),
	"\u00a0Ada\u00a0",
	"\u3000",
	...OTHER,
];

export const NAME_VALUES: unknown[] = NAMES;
export const RENAMES: unknown[] = [
	...NAMES.map((name) => ({ name })),
	{ name: "Ada", image: "https://example.com/a.png" },
	{ image: "https://example.com/a.png" },
	{},
	...OTHER,
];
export const PASSWORD_ANSWERS: unknown[] = [
	{ user: { email: "ada@example.com" } },
	{ user: { email: "ada@example.com", name: "Ada" }, token: "t" },
	{ user: { email: "" } },
	{ user: { email: 5 } },
	{ user: { email: null } },
	{ user: {} },
	{ user: null },
	{ user: [] },
	{ user: "ada@example.com" },
	{},
	{ error: { message: "nope" } },
	...OTHER,
];
const ID = "w-1";
const QUERY = "client_id=c&scope=mcp";
export const WORKSPACE_CHOICES: unknown[] = [
	{ workspaceId: ID, oauth_query: QUERY },
	{ workspaceId: ID, oauth_query: QUERY, other: 1 },
	...[
		"",
		"a".repeat(128),
		"a".repeat(129),
		"\u{1F600}".repeat(64),
		"\u{1F600}".repeat(65),
		...OTHER,
	].map((workspaceId) => ({ workspaceId, oauth_query: QUERY })),
	...["", "q", "a".repeat(16_384), "a".repeat(16_385), ...OTHER].map((oauth_query) => ({
		workspaceId: ID,
		oauth_query,
	})),
	{ workspaceId: "", oauth_query: "" },
	{ oauth_query: QUERY },
	{ workspaceId: ID },
	...OTHER,
];
