/** Logout token claims and bodies a provider might send, for the test that reads them as zod did. */

const OTHER: unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const EVENT = "http://schemas.openid.net/event/backchannel-logout";
const events = { [EVENT]: {} };
const BASE = { iss: "https://id.example", aud: "agents", iat: 1, exp: 2, jti: "j", events };

export const LOGOUT_CLAIMS: unknown[] = [
	{ ...BASE, sub: "u-1" },
	{ ...BASE, sid: "s-1" },
	{ ...BASE, sub: "u-1", sid: "s-1" },
	{ sid: "s-1", sub: "u-1", events },
	{ ...BASE },
	{ ...BASE, sub: "" },
	{ ...BASE, sid: "" },
	{ ...BASE, sub: "", sid: "s-1" },
	...OTHER.map((sub) => ({ ...BASE, sub })),
	...OTHER.map((sid) => ({ ...BASE, sid })),
	...OTHER.map((nonce) => ({ ...BASE, sub: "u-1", nonce })),
	{ ...BASE, sub: "u-1", nonce: "n" },
	{ ...BASE, sub: "u-1", events: { [EVENT]: { reason: "x", n: 1 } } },
	{ ...BASE, sub: "u-1", events: { [EVENT]: {}, other: {} } },
	{ ...BASE, sub: "u-1", events: { other: {} } },
	...OTHER.map((value) => ({ ...BASE, sub: "u-1", events: { [EVENT]: value } })),
	...OTHER.map((value) => ({ ...BASE, sub: "u-1", events: value })),
	{ iss: "https://id.example", sub: "u-1" },
	...OTHER,
];

export const LOGOUT_BODIES: unknown[] = [
	{},
	{ logout_token: "a.b.c" },
	{ logout_token: "" },
	{ logout_token: "x".repeat(8192) },
	{ logout_token: "x".repeat(8193) },
	{ logout_token: "\u{1F600}".repeat(4096) },
	{ logout_token: "\u{1F600}".repeat(4097) },
	{ logout_token: "a.b.c", state: "s" },
	...OTHER.map((logout_token) => ({ logout_token })),
	...OTHER,
];
