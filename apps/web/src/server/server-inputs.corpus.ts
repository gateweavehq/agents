/** A sender's address, a backup cursor and an account deletion's body, read as zod read them. */

const OTHER: unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];

export const SENDERS: string[] = [
	"ada@example.com",
	"Ada Lovelace <ada@example.com>",
	'"Ada" <ada@example.com>',
	"  ada@example.com  ",
	"<ada@example.com>",
	"Ada <ada@example>",
	"Ada <a..b@example.com>",
	"ada@example.c",
	"ada.lovelace+agents@mail.example.co.uk",
	"o'brien@example.ie",
	"ada@-example.com",
	"ada@example-.com",
	"ada@xn--bcher-kva.example",
	".ada@example.com",
	"ada.@example.com",
	"ada@example..com",
	"ADA@EXAMPLE.COM",
	"ada@ex_ample.com",
	"ada lovelace@example.com",
	"Ada <ada@example.com",
	"",
	"no-reply",
	`${"a".repeat(300)}@example.com`,
];

export const CURSORS: unknown[] = [
	"abc",
	"a-b_C9",
	"a".repeat(64),
	"a".repeat(65),
	"",
	"a.b",
	"a b",
	"conversation.w.1",
	"\u{1F600}",
	...OTHER,
];

export const DELETE_BODIES: unknown[] = [
	{},
	{ password: "secret" },
	{ password: "" },
	{ password: "x".repeat(1024) },
	{ password: "x".repeat(1025) },
	{ password: "\u{1F600}".repeat(512) },
	{ password: "\u{1F600}".repeat(513) },
	{ password: undefined },
	{ password: null },
	{ password: 5 },
	{ password: "x", other: 1 },
	{ other: 1 },
	...OTHER,
];
