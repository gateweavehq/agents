import type { UIMessageChunk } from "ai";
export async function forwardTurn(
	ui: AsyncIterable<UIMessageChunk>,
	write: (chunk: UIMessageChunk) => void,
	refusal: () => string | null,
	onBroken: (message: string) => Promise<void>,
) {
	try {
		for await (const chunk of ui) {
			if (chunk.type === "error" && refusal()) continue;
			write(chunk);
		}
	} catch (error) {
		// A rejected turn still needs a terminal frame when the iterator fails.
		// Unrelated failures belong to the caller's ordinary error handler.
		const message = refusal();
		if (!message) throw error;
		await onBroken(message);
	}
	const message = refusal();
	if (message) write({ type: "error", errorText: message });
}
