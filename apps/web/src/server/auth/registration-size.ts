import { readText } from "../body";

/**
 * Anyone may register an MCP client, so a registration is read only up to a size before Better Auth
 * sees it (SEC-141). A real one (a name, a few redirect addresses, a logo address) is a few hundred
 * bytes; sixteen KiB leaves room for any client while keeping a stored row small.
 */
export const MAX_REGISTRATION_BYTES = 16 * 1024;

const REGISTRATION_PATH = "/api/auth/oauth2/register";

const isRegistration = (request: Request) =>
	request.method === "POST" &&
	new URL(request.url).pathname.replace(/\/+$/, "").toLowerCase() === REGISTRATION_PATH;

const tooLarge = () =>
	Response.json(
		{
			error: "invalid_client_metadata",
			error_description: `A client registration may be at most ${MAX_REGISTRATION_BYTES / 1024} KiB.`,
		},
		{ status: 413 },
	);

/** The request as Better Auth may read it, or the refusal of a registration that is too large. */
export async function boundedRegistration(request: Request): Promise<Request | Response> {
	if (!isRegistration(request)) return request;
	const body = await readText(request, MAX_REGISTRATION_BYTES);
	if (body === null) return tooLarge();
	return new Request(request.url, { method: request.method, headers: request.headers, body });
}
