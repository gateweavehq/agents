/**
 * What a token endpoint might answer a refresh with. Whether zod took each was recorded on the
 * parent of the commit that moved this reader to Valibot (AGT-391) in mcp-refresh.cases.json, in
 * this order; only that is read.
 */
const good = {
	access_token: "at",
	token_type: "Bearer",
	refresh_token: "rt",
	id_token: "it",
	expires_in: 3600,
	scope: "read",
	issuer: "https://auth.example",
	authorization_server: "https://auth.example/",
	token_endpoint: "https://auth.example/token",
};
const LINKS: readonly unknown[] = [
	"https://a.example",
	"http://localhost:8080/x",
	" https://a.example ",
	"\thttps://a.example/\n",
	"https://a.exa\tmple",
	"javascript:alert(1)",
	" javascript:alert(1)",
	"JAVASCRIPT:alert(1)",
	"data:text/plain,x",
	"vbscript:x",
	"mailto:a@example.com",
	"file:///etc/passwd",
	"custom:x",
	"a.example",
	"/token",
	"",
	" ",
	"https://",
	"https://[::1]/",
	"https://exa mple.com",
	"http://例え.jp",
	5,
	null,
	undefined,
];
const TEXT: readonly unknown[] = ["", "x", 5, null, undefined];

export const REFRESH_ANSWERS: unknown[] = [
	good,
	{ access_token: "at", token_type: "bearer" },
	...["access_token", "token_type"].flatMap((key) =>
		TEXT.map((item) => ({ ...good, [key]: item })),
	),
	...["refresh_token", "id_token", "scope"].flatMap((key) =>
		TEXT.map((item) => ({ ...good, [key]: item })),
	),
	...[0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3600", null, undefined].map((item) => ({
		...good,
		expires_in: item,
	})),
	...["issuer", "authorization_server", "token_endpoint"].flatMap((key) =>
		LINKS.map((item) => ({ ...good, [key]: item })),
	),
	{ ...good, extra: { a: 1 } },
	{},
	[],
	null,
	"x",
	5,
];
