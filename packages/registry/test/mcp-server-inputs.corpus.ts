/**
 * What the MCP servers might read: what the OAuth client kept for a server, as JSON gives it back,
 * the state a server sends back, and a health check's generation, lease, time and result. What zod
 * kept of each, or that it refused it (with its error for the readers that throw), was recorded on
 * the parent of the commit that moved these readers to Valibot (AGT-391) in
 * mcp-server-inputs.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const EMOJI = "\u{1F600}";
const UUID = "123e4567-e89b-42d3-a456-426614174000";

/** What the OAuth client kept: always text JSON wrote, read back. */
export const OAUTH_JSON: readonly unknown[] = [
	...[
		'{"access_token":"t","token_type":"Bearer","expires_in":3600,"scope":"a b"}',
		'{"client_id":"c","redirect_uris":["https://e.com/cb"],"grant_types":["authorization_code"]}',
		'{"a":{"b":{"c":[1,2,{"d":null}]}}}',
		'{"a":1.5e300,"b":-0,"c":true,"d":false,"e":null,"f":""}',
		'{"__proto__":{"x":1},"constructor":"c","prototype":1}',
		'{"z":1,"a":2,"10":3,"1":4}',
		'{"":1}',
		"{}",
		"[]",
		"[1]",
		'"x"',
		"1",
		"true",
		"null",
	].map((text) => JSON.parse(text)),
	{ a: Number.NaN },
	{ a: Number.POSITIVE_INFINITY },
	{ a: undefined },
	{ a: [undefined] },
	{ a: () => 1 },
	{ a: new Date(0) },
	{ a: 1n },
	{ [Symbol("s")]: 1, a: 1 },
	undefined,
];

export const MCP_SERVER_INPUTS = {
	oauthState: [
		"s",
		"",
		"x".repeat(200),
		"x".repeat(201),
		EMOJI.repeat(100),
		EMOJI.repeat(101),
		...OTHER,
	],
	healthGeneration: [
		0,
		1,
		-1,
		1.5,
		Number.MAX_SAFE_INTEGER,
		Number.MAX_SAFE_INTEGER + 1,
		Number.NaN,
		-0,
		...OTHER,
	],
	leaseId: [
		UUID,
		UUID.toUpperCase(),
		"00000000-0000-0000-0000-000000000000",
		"ffffffff-ffff-ffff-ffff-ffffffffffff",
		"123e4567-e89b-02d3-a456-426614174000",
		"123e4567-e89b-92d3-a456-426614174000",
		"123e4567-e89b-42d3-c456-426614174000",
		"123e4567e89b42d3a456426614174000",
		`{${UUID}}`,
		` ${UUID}`,
		"",
		...OTHER,
	],
	checkedTime: [
		0,
		1.5,
		-1,
		Number.MAX_VALUE,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		Number.NEGATIVE_INFINITY,
		...OTHER,
	],
	healthResult: [
		{ state: "connected" },
		{ state: "needs-reconnecting", reason: "r" },
		{ state: "could-not-check", reason: "x".repeat(1000) },
		{ state: "could-not-check", reason: "x".repeat(1001) },
		{ state: "could-not-check", reason: EMOJI.repeat(500) },
		{ state: "could-not-check", reason: EMOJI.repeat(501) },
		{ state: "connected", reason: undefined },
		{ state: "connected", reason: null },
		{ state: "connected", reason: 5 },
		{ reason: "r", state: "connected", extra: 1 },
		{ state: "Connected" },
		{ state: "" },
		{},
		...OTHER,
	],
} satisfies Record<string, readonly unknown[]>;

export type McpServerInput = keyof typeof MCP_SERVER_INPUTS;
