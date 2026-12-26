/**
 * What GitHub might answer an OAuth code with. What zod kept of each, or the error it threw, was
 * recorded on the parent of the commit that moved this reader to Valibot (AGT-391) in
 * oauth-token.cases.json, in this order.
 */
export const TOKEN_ANSWERS: unknown[] = [
	{ access_token: "gho_x", token_type: "bearer", scope: "" },
	{ access_token: "" },
	{ access_token: 5 },
	{ access_token: null },
	{ access_token: "gho_x", error: "bad" },
	{
		error: "bad_verification_code",
		error_description: "The code passed is incorrect.",
		error_uri: "x",
	},
	{ error: "bad" },
	{ error: "" },
	{ error: 5 },
	{ error: "bad", error_description: 5 },
	{ error: "bad", error_description: null },
	{ error: "bad", error_description: undefined },
	{ error_description: "x" },
	{},
	[],
	null,
	"x",
	5,
	true,
];
