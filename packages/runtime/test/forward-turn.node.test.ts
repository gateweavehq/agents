import type { UIMessageChunk } from "ai";
import { expect, it, vi } from "vitest";
import { forwardTurn } from "../src/forward-turn";

it.each(["provider error", "disconnect", "both"])(
	"delivers a single refusal after %s",
	async (ending) => {
		const chunks: UIMessageChunk[] = [];
		const record = vi.fn(async (_message: string) => {});
		let refused = false;
		async function* reply(): AsyncGenerator<UIMessageChunk> {
			yield { type: "start" };
			refused = true;
			if (ending !== "disconnect") yield { type: "error", errorText: "provider error" };
			if (ending !== "provider error") throw new Error("transport lost");
		}
		await forwardTurn(
			reply(),
			(chunk) => chunks.push(chunk),
			() => (refused ? "refusal" : null),
			record,
		);
		expect(chunks).toEqual([{ type: "start" }, { type: "error", errorText: "refusal" }]);
		if (ending !== "provider error") expect(record).toHaveBeenCalledWith("refusal");
		else expect(record).not.toHaveBeenCalled();
	},
);

it("leaves a stop or ordinary error alone when there is no pending refusal", async () => {
	const chunks: UIMessageChunk[] = [];
	async function* reply(): AsyncGenerator<UIMessageChunk> {
		yield { type: "error", errorText: "stopped" };
		throw new Error("transport lost");
	}
	await expect(
		forwardTurn(
			reply(),
			(chunk) => chunks.push(chunk),
			() => null,
			vi.fn(),
		),
	).rejects.toThrow("transport lost");
	expect(chunks).toEqual([{ type: "error", errorText: "stopped" }]);
});
