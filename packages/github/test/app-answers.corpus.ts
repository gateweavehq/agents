/**
 * What GitHub might answer the app's own requests with. What zod kept of each, or the error it
 * threw, was recorded on the parent of the commit that moved these readers to Valibot (AGT-391)
 * in app-answers.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const TEXT: readonly unknown[] = ["", "x", 5, null, undefined];
const INTS: readonly unknown[] = [
	1,
	0,
	-1,
	1.5,
	Number.MAX_SAFE_INTEGER + 1,
	Number.NaN,
	"1",
	null,
	undefined,
];

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, ...OTHER);
	return out;
}

const repository = {
	id: 1,
	name: "agents",
	owner: { login: "gateweavehq", id: 2 },
	default_branch: "main",
	private: true,
	fork: false,
};
const userAccount = { id: 2, login: "gateweavehq", type: "Organization", url: "x" };

export const APP_ANSWERS = {
	installationSchema: cases(
		{
			id: 11,
			account: { login: "gateweavehq", type: "Organization", id: 2 },
			suspended_at: null,
			app_id: 3,
		},
		{
			id: INTS,
			account: [
				{ login: "a", type: "User" },
				{ login: 5, type: "User" },
				{ login: "a" },
				null,
				undefined,
				"x",
			],
			suspended_at: ["2026-12-26T18:00:00Z", "", null, undefined, 5],
		},
	),
	repositoryPage: cases(
		{ total_count: 1, repositories: [repository], repository_selection: "all" },
		{
			total_count: [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1", null, undefined],
			repositories: [
				[],
				[{ ...repository, id: 1.5 }],
				[{ ...repository, owner: {} }],
				[{ ...repository, private: "true" }],
				[{ ...repository, private: undefined }],
				[{ id: 1, name: "agents", owner: { login: "a" }, default_branch: "main" }],
				[{ ...repository, default_branch: null }],
				[{ ...repository, name: undefined }],
				[repository, null],
				"x",
				null,
			],
		},
	),
	tokenSchema: cases(
		{ token: "ghs_x", expires_at: "2026-12-26T19:00:00Z", permissions: {} },
		{ token: TEXT, expires_at: TEXT },
	),
	appSchema: cases({ slug: "gateweave-agents", id: 1 }, { slug: TEXT }),
	botSchema: cases(
		{ id: 5, login: "gateweave-agents[bot]", type: "Bot" },
		{ id: INTS, login: TEXT },
	),
	userInstallationPage: cases(
		{ total_count: 1, installations: [{ id: 11, account: userAccount, app_id: 3 }] },
		{
			total_count: [0, 1.5, Number.NaN, "1", null, undefined],
			installations: [
				[],
				[{ id: 11, account: null }],
				[{ id: 11 }],
				[{ id: 11, account: undefined }],
				[{ id: 11, account: { slug: "enterprise", name: "E" } }],
				[{ id: 11, account: { ...userAccount, id: 1.5 } }],
				[{ id: 11, account: { ...userAccount, login: null } }],
				[{ id: 11, account: "x" }],
				[{ id: 11, account: 5 }],
				[{ id: 1.5, account: userAccount }],
				[{ id: "11", account: userAccount }],
				[{ account: userAccount }],
				[null],
				"x",
				null,
			],
		},
	),
	userSchema: cases({ id: 4, login: "x" }, { id: INTS }),
	membershipSchema: cases(
		{ state: "active", role: "admin", user: {} },
		{ state: TEXT, role: TEXT },
	),
} satisfies Record<string, readonly unknown[]>;

export type AppAnswer = keyof typeof APP_ANSWERS;
