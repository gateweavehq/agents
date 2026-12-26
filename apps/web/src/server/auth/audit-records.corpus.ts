/** What audited paths answer and were asked, for the test that turns them into events as zod did. */

const OTHER: unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const S: unknown[] = ["x", "", ...OTHER];

type Case = { path: string; answer: unknown; body?: unknown; replaced?: Record<string, string> };

/** Each key of `base` set to each of `values` once, and left out once. */
function vary(base: Record<string, unknown>, values: unknown[]): Record<string, unknown>[] {
	return Object.keys(base).flatMap((key) => [
		...values.map((value) => ({ ...base, [key]: value })),
		Object.fromEntries(Object.entries(base).filter(([k]) => k !== key)),
	]);
}

const INVITE = { id: "i-1", email: "Ada@Example.COM", role: "member", organizationId: "o-1" };
const CANCEL = { id: "i-1", email: "Ada@Example.COM", organizationId: "o-1" };
const JOINED = { userId: "u-1", organizationId: "o-1", role: "admin" };
const REMOVED = { userId: "u-1", organizationId: "o-1" };
const ROLE = { userId: "u-1", organizationId: "o-1", role: "admin" };
const UPDATE = { id: "o-1", name: "Acme", slug: "acme" };

export const AUDIT_CASES: Case[] = [
	...[INVITE, { ...INVITE, status: "pending" }, ...vary(INVITE, S), ...OTHER].map((answer) => ({
		path: "/organization/invite-member",
		answer,
	})),
	...[
		{ resend: true },
		{ resend: false },
		{ resend: "true" },
		{ resend: 1 },
		{ resend: true, email: "a@b.c" },
		{},
		...OTHER,
	].map((body) => ({ path: "/organization/invite-member", answer: INVITE, body })),
	...[CANCEL, ...vary(CANCEL, S), ...OTHER].map((answer) => ({
		path: "/organization/cancel-invitation",
		answer,
	})),
	...[
		{ member: JOINED },
		{ member: JOINED, invitation: { id: "i" } },
		...vary(JOINED, S).map((member) => ({ member })),
		...OTHER.map((member) => ({ member })),
		...OTHER,
	].map((answer) => ({ path: "/organization/accept-invitation", answer })),
	...[
		{ member: REMOVED },
		...vary(REMOVED, S).map((member) => ({ member })),
		...OTHER.map((member) => ({ member })),
		...OTHER,
	].map((answer) => ({ path: "/organization/remove-member", answer })),
	...[ROLE, ...vary(ROLE, S), ...OTHER].map((answer) => ({
		path: "/organization/update-member-role",
		answer,
	})),
	...[{ role: "admin" }, { role: "member" }, {}].map((replaced) => ({
		path: "/organization/update-member-role",
		answer: ROLE,
		replaced,
	})),
	...[REMOVED, ...vary(REMOVED, S), ...OTHER].map((answer) => ({
		path: "/organization/leave",
		answer,
	})),
	...[UPDATE, ...vary(UPDATE, S), ...OTHER].map((answer) => ({
		path: "/organization/update",
		answer,
		body: { data: { name: "Acme", slug: "acme" } },
	})),
	...[
		{ data: { name: "Acme" } },
		{ data: { slug: "acme" } },
		{ data: { name: undefined } },
		{ data: { name: 5 } },
		{ data: { name: null } },
		{ data: { name: ["Acme"], slug: 5 } },
		{ data: { slug: { value: "acme" } } },
		{ data: { slug: null } },
		{ data: { logo: "x" } },
		{ data: {} },
		{ data: null },
		{ data: [] },
		{ data: "name" },
		{ organizationId: "o-1" },
		...OTHER,
	].flatMap((body) =>
		[{}, { name: "Old", slug: "old" }, { name: "Acme", slug: "acme" }, { name: "Old" }].map(
			(replaced) => ({ path: "/organization/update", answer: UPDATE, body, replaced }),
		),
	),
];
