/** What the auth hooks are handed: an invitee's address, and Better Auth's requests and answers. */

const OTHER: unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const IDS: unknown[] = ["m-1", "", " ", ...OTHER];

export const CONFIG_READS: { reader: string; value: unknown }[] = [
	...[
		"ada@example.com",
		"ada.lovelace+x@mail.example.co.uk",
		"ada@example",
		"ada@example.c",
		"a..b@example.com",
		".ada@example.com",
		"ada.@example.com",
		"o'brien@example.ie",
		"ada@-example.com",
		"ada@xn--bcher-kva.example",
		`${"a".repeat(300)}@example.com`,
		"",
		"ada",
		"ada lovelace@example.com",
	].map((value) => ({ reader: "invitee", value })),
	...IDS.map((id) => ({ reader: "leftMember", value: { id, organizationId: "o-1" } })),
	...IDS.map((organizationId) => ({ reader: "leftMember", value: { id: "m-1", organizationId } })),
	...[
		{ id: "m-1", organizationId: "o-1", role: "member", userId: "u-1" },
		{ id: "m-1" },
		...OTHER,
	].map((value) => ({ reader: "leftMember", value })),
	...IDS.map((memberId) => ({ reader: "roleChange", value: { memberId, role: "admin" } })),
	...[{}, { memberId: "m-1", organizationId: "o-1" }, ...OTHER].map((value) => ({
		reader: "roleChange",
		value,
	})),
	...IDS.map((organizationId) => ({
		reader: "workspaceUpdate",
		value: { organizationId, data: { name: "n" } },
	})),
	...[{}, { data: { name: "n" } }, ...OTHER].map((value) => ({ reader: "workspaceUpdate", value })),
];
