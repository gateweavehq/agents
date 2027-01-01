// A GitLab that never answers: only the caller's time limit ends the request.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	GitLabError,
	gitlabCommit,
	gitlabOpenMergeRequest,
	gitlabUpdateMergeRequest,
	gitlabUser,
} from "../src/gitlab/client";

const real = AbortSignal.timeout.bind(AbortSignal);
const silent = ((_input: unknown, init?: RequestInit) =>
	new Promise<Response>((_, reject) => {
		init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
	})) as typeof fetch;
/** Takes the request and sends its headers, and then never the rest of its body. */
const stalled = (async (_input: unknown, init?: RequestInit) =>
	new Response(
		new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"id":'));
				init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
			},
		}),
		{ status: 201 },
	)) as typeof fetch;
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

	it("says the same of a write whose answer stops half way", async () => {
		vi.spyOn(AbortSignal, "timeout").mockImplementation(() => real(5));
		const slow = { ...access, fetch: stalled };
		const text = { title: "t", description: "d" };
		const writes = [
			() => gitlabCommit(slow, "7", { branch: "b", startSha: null, message: "m", actions: [] }),
			() => gitlabOpenMergeRequest(slow, "7", { ...text, sourceBranch: "b", targetBranch: "main" }),
			() => gitlabUpdateMergeRequest(slow, "7", 1, text),
		];
		for (const write of writes) {
			const error = await write().catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(GitLabError);
			expect((error as Error).message).toBe(
				"https://gitlab.example.test gave no answer. The change may have been made; look there before trying again",
			);
		}
	}, 2_000);
});
