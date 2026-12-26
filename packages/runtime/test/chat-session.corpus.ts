/**
 * Headers a chat socket might be opened with. What zod's reader kept of each was recorded on the
 * parent of the commit that moved it to Valibot (AGT-391) in chat-session.cases.json, in this order.
 */
const good = { id: "s-1", userId: "u-1", expiresAt: 1_800_000_000_000, extra: "x" };
const values: unknown[] = [
	good,
	{ id: "s", userId: "u", expiresAt: 0 },
	{ id: "s", userId: "u", expiresAt: -1.5 },
	{ id: "s", userId: "u", expiresAt: 1e308 },
	{ id: "", userId: "u", expiresAt: 1 },
	{ id: "s", userId: "", expiresAt: 1 },
	{ id: " ", userId: "\u0000", expiresAt: 1 },
	{ id: "😀", userId: "\ud800", expiresAt: 1 },
	{ id: 5, userId: "u", expiresAt: 1 },
	{ id: "s", userId: null, expiresAt: 1 },
	{ id: "s", userId: "u", expiresAt: "1" },
	{ id: "s", userId: "u", expiresAt: null },
	{ id: "s", userId: "u" },
	{ id: "s", expiresAt: 1 },
	{ userId: "u", expiresAt: 1 },
	{},
	[],
	[good],
	null,
	5,
	"s",
	true,
];
export const CHAT_SESSION_HEADERS: string[] = [
	...values.map((value) => JSON.stringify(value)),
	"",
	"{",
	"not json",
	'{"id":"s","userId":"u","expiresAt":1,"id":""}',
	'{"id":"s","userId":"u","expiresAt":1e400}',
	'{"__proto__":{"id":"s"},"userId":"u","expiresAt":1}',
];
