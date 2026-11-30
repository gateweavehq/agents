import { lookup } from "node:dns/promises";
import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * Client metadata transport that runs in workerd. The Node transport pins connections through
 * `node:https`'s lookup hook, which workerd does not implement. DNS answers are validated here;
 * because a standard Workers `fetch` cannot pin the approved address, rebinding protection rests
 * on Cloudflare's public-network egress rules. Redirects are never followed.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
	const url = new URL(input instanceof Request ? input.url : input);
	if (url.protocol !== "https:") {
		throw new TypeError("Client metadata transport requires an HTTPS URL");
	}
	const method = init?.method ?? (input instanceof Request ? input.method : "GET");
	if (method !== "GET" && method !== "HEAD") {
		throw new TypeError("Client metadata transport supports only GET and HEAD");
	}
	if (!isPublicRoutableHost(url.hostname)) {
		throw new TypeError("Client metadata host must be public-routable");
	}
	const answers = await lookup(url.hostname, { all: true, verbatim: true });
	if (answers.length === 0 || answers.some(({ address }) => !isPublicRoutableHost(address))) {
		throw new TypeError("Client metadata host must resolve only to public-routable addresses");
	}
	return fetch(input, { ...init, redirect: "manual" });
};
