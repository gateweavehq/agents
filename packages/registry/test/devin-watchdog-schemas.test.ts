import * as v from "valibot";
import { expect, it } from "vitest";
import { devinWatchdogSchemas } from "../src/devin-watchdog";
import recordings from "./devin-watchdog-schemas.cases.json";
import { WATCHDOG_INPUTS, type WatchdogInput } from "./devin-watchdog-schemas.corpus";

// The watchdog reads only whether a value passed and what was kept, never why one failed.
it("keeps and refuses what the Devin watchdog reads as zod did", () => {
	const answers = (Object.entries(WATCHDOG_INPUTS) as [WatchdogInput, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				const result = v.safeParse(devinWatchdogSchemas[name], value);
				if (!result.success) return { kept: false };
				const kept: unknown = result.output;
				// Keys in the order they were kept, which JSON alone would not show for one left undefined.
				return { kept, keys: typeof kept === "object" && kept !== null ? Object.keys(kept) : null };
			}),
	);
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
