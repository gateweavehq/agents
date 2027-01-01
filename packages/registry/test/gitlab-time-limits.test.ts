// A GitLab that never answers: only the caller's time limit ends the request.
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitlabUpdateMergeRequest, gitlabUser } from "../src/gitlab/client";

const real = AbortSignal.timeout.bind(AbortSignal);
const silent = ((_input: unknown, init?: RequestInit) =>
	new Promise<Response>((_, reject) => {
		init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
	})) as typeof fetch;
const access = { baseUrl: "https://gitlab.example.test", token: "t", fetch: silent };

afterEach(() => {
	vi.restoreAllMocks();
});

describe("GitLab time limits", () => {
	it("gives up on a read, and does not call a write without an answer refused", async () => {
		const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => real(5));
		await expect(gitlabUser(access)).rejects.toThrow("could not be reached");
		const input = { title: "t", description: "d" };
		await expect(gitlabUpdateMergeRequest(access, "7", 1, input)).rejects.toThrow(
			"The change may have been made",
		);
		expect(limit.mock.calls).toEqual([[30_000], [30_000]]);
	}, 2_000);
});
