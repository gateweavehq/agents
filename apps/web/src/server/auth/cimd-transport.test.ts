import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "./cimd-transport";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));

const lookupMock = vi.mocked(
	lookup as unknown as (
		hostname: string,
		options: { all: true; verbatim?: boolean },
	) => Promise<LookupAddress[]>,
);

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe("client metadata Workers transport", () => {
	it.each(["127.0.0.1", "10.0.0.1"])(
		"refuses a host resolving to %s before fetching",
		async (address) => {
			lookupMock.mockResolvedValue([{ address, family: 4 }]);
			const fetchMock = vi.fn<typeof fetch>();
			vi.stubGlobal("fetch", fetchMock);

			await expect(
				fetchClientMetadataResource("https://client.example/oauth/client.json"),
			).rejects.toThrow("public-routable");
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);

	it("refuses an empty DNS answer before fetching", async () => {
		lookupMock.mockResolvedValue([]);
		const fetchMock = vi.fn<typeof fetch>();
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			fetchClientMetadataResource("https://client.example/oauth/client.json"),
		).rejects.toThrow("public-routable");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("refuses a mixed public and private answer before fetching", async () => {
		lookupMock.mockResolvedValue([
			{ address: "93.184.216.34", family: 4 },
			{ address: "10.0.0.1", family: 4 },
		]);
		const fetchMock = vi.fn<typeof fetch>();
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			fetchClientMetadataResource("https://client.example/oauth/client.json"),
		).rejects.toThrow("public-routable");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("fetches a public answer without following redirects", async () => {
		lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
		const metadata = Response.json({ client_id: "https://client.example/oauth/client.json" });
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(metadata);
		vi.stubGlobal("fetch", fetchMock);

		const response = await fetchClientMetadataResource("https://client.example/oauth/client.json");
		expect(response).toBe(metadata);
		expect(fetchMock).toHaveBeenCalledWith("https://client.example/oauth/client.json", {
			redirect: "manual",
		});
	});
});
