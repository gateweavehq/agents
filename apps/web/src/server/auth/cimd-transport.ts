import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * Client metadata transport that runs in workerd. The Node transport pins connections through
 * `node:https`'s lookup hook, which workerd does not implement. A Worker's public-network fetch
 * keeps the TLS identity on the requested host, refuses private/local DNS answers, and here never
 * follows a redirect.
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
	return fetch(input, { ...init, redirect: "manual" });
};
