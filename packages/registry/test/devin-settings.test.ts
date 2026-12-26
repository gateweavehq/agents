import * as v from "valibot";
import { expect, it } from "vitest";
import { devinMessageSenderSchemas } from "../src/devin-message-sender";
import { devinTrackHookSetting } from "../src/devin-track-hook";
import recordings from "./devin-settings.cases.json";
import { SETTINGS_INPUTS, type SettingsInput } from "./devin-settings.corpus";

const SCHEMAS: Record<SettingsInput, v.GenericSchema> = {
	hookSetting: devinTrackHookSetting,
	senderSetting: devinMessageSenderSchemas.senderConfig,
	preparedDispatch: devinMessageSenderSchemas.preparedDispatch,
	dispatchId: devinMessageSenderSchemas.dispatchId,
};

// The hook and the sender read only whether a value passed and what was kept, never why one failed.
it("keeps and refuses the Devin hook's and sender's settings as zod did", () => {
	const answers = (Object.entries(SETTINGS_INPUTS) as [SettingsInput, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				const result = v.safeParse(SCHEMAS[name], value);
				return { kept: result.success ? result.output : false };
			}),
	);
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
