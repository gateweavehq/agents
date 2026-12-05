import type { LanguageModelV4, LanguageModelV4Usage } from "@ai-sdk/provider";
import { RELEASE_SCRIPT_MODEL, RELEASE_SCRIPT_PROVIDER } from "@gateweave/agents-model";
import { simulateReadableStream } from "ai";

const TEXT = "The authenticated staging release fixture completed.";
const finishReason = { unified: "stop", raw: undefined } as const;
const usage: LanguageModelV4Usage = {
	inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 0, text: 0, reasoning: 0 },
};

export const releaseScriptedModel: LanguageModelV4 = {
	specificationVersion: "v4",
	provider: RELEASE_SCRIPT_PROVIDER,
	modelId: RELEASE_SCRIPT_MODEL,
	supportedUrls: {},
	async doGenerate() {
		return { content: [{ type: "text", text: TEXT }], finishReason, usage, warnings: [] };
	},
	async doStream() {
		return {
			stream: simulateReadableStream({
				chunks: [
					{ type: "stream-start", warnings: [] },
					{ type: "response-metadata", modelId: RELEASE_SCRIPT_MODEL },
					{ type: "text-start", id: "release" },
					{ type: "text-delta", id: "release", delta: TEXT },
					{ type: "text-end", id: "release" },
					{ type: "finish", finishReason, usage },
				],
				initialDelayInMs: null,
				chunkDelayInMs: null,
			}),
		};
	},
};
