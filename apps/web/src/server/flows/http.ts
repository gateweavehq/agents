/**
 * A flow's HTTP step: one request to a public https address, never to this machine or a private
 * network, also not through a redirect, within a time limit, keeping only so much of the answer.
 */
import { lookup } from "node:dns/promises";
import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import { FLOW_LIMITS } from "@gateweave/agents-model";

export interface FlowRequest {
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	url: string;
	/** `secret` headers are left out once a redirect leads to another origin, as all are. */
	headers: [string, string][];
	body?: string;
	timeoutSeconds: number;
}

export interface FlowAnswer {
	status: number;
	body: string;
}

export interface Network {
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	/** The addresses a host name has. */
	resolve: (host: string) => Promise<string[]>;
}

export const publicNetwork: Network = {
	fetch: (url, init) => fetch(url, init),
	resolve: async (host) =>
		(await lookup(host, { all: true, verbatim: true })).map(({ address }) => address),
};

/** A request that asking again cannot make right. */
export class FlowRequestRefused extends Error {}

const REDIRECTS = 3;

async function publicUrl(written: string, network: Network): Promise<URL> {
	const url = URL.parse(written);
	if (url?.protocol !== "https:" || url.username || url.password) {
		throw new FlowRequestRefused("Only a plain https address is reached");
	}
	const refused = new FlowRequestRefused(`${url.hostname} is not a public address`);
	if (!isPublicRoutableHost(url.hostname)) throw refused;
	const addresses = await network.resolve(url.hostname.replace(/^\[|\]$/g, "")).catch((error) => {
		// The lookup's own words name a system call. Asking again can still find it.
		console.error("flows: a host could not be looked up", error);
		throw new Error(`No server was found at ${url.hostname}`);
	});
	if (addresses.length === 0 || !addresses.every((each) => isPublicRoutableHost(each))) {
		throw refused;
	}
	return url;
}

async function readAtMost(response: Response, most: number): Promise<string> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let size = 0;
	while (size < most) {
		const { done, value } = await reader.read();
		if (done) return text + decoder.decode();
		text += decoder.decode(value.subarray(0, most - size), { stream: true });
		size += value.byteLength;
	}
	await reader.cancel();
	return text;
}

export async function sendFlowRequest(
	request: FlowRequest,
	network: Network = publicNetwork,
): Promise<FlowAnswer> {
	// One limit for the whole way, redirects included.
	const signal = AbortSignal.timeout(
		Math.min(request.timeoutSeconds, FLOW_LIMITS.requestSeconds) * 1000,
	);
	let url = await publicUrl(request.url, network);
	let headers = request.headers;
	for (let hop = 0; ; hop++) {
		const response = await network.fetch(url.href, {
			method: request.method,
			headers,
			body: request.method === "GET" ? undefined : request.body,
			redirect: "manual",
			signal,
		});
		const location = response.headers.get("location");
		if (response.status < 300 || response.status >= 400 || !location) {
			return {
				status: response.status,
				body: await readAtMost(response, FLOW_LIMITS.answerBytes),
			};
		}
		await response.body?.cancel();
		// A send goes where it was written to go, once.
		if (request.method !== "GET") throw new FlowRequestRefused("A send does not follow a redirect");
		if (hop >= REDIRECTS) throw new FlowRequestRefused("Too many redirects");
		const next = await publicUrl(new URL(location, url).href, network);
		if (next.origin !== url.origin) headers = [];
		url = next;
	}
}
