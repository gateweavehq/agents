/**
 * What owners and admins send for a setup: its name, description and coding agents, and the
 * library assets it pins. What zod's setupInput and setupPins made of each (their problems, or the
 * value kept) was recorded on the parent of the commit that added this file (AGT-391) in
 * setups.cases.json, in this order. The web forms reuse these.
 */
import { SETUP_RUNTIMES } from "../src/vocabulary";
import { PROJECT_DESCRIPTIONS, PROJECT_NAMES } from "./teams.corpus";

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);

export const RUNTIME_LISTS: readonly unknown[] = [
	["claude-code"],
	["cursor", "claude-code"],
	[...SETUP_RUNTIMES],
	[...SETUP_RUNTIMES].reverse(),
	["codex", "codex"],
	[...SETUP_RUNTIMES, "claude-code"],
	[...SETUP_RUNTIMES, "aider"],
	[],
	["aider"],
	["Claude-Code"],
	[""],
	["claude-code", 5],
	["claude-code", null],
	"claude-code",
	...OTHER,
];

const pin = (assetId: unknown, version: unknown = 1) => ({ assetId, version });
/** `n` pins, a-1 to a-n, each at version 1. */
const pins = (n: number) => Array.from({ length: n }, (_, i) => pin(`a-${i + 1}`));
export const PIN_ASSET_IDS: readonly unknown[] = [
	"a-1",
	"  a-1  ",
	"",
	text(64),
	text(65),
	...OTHER,
];
export const PIN_VERSIONS: readonly unknown[] = [
	1,
	3,
	0,
	-1,
	1.5,
	2 ** 53,
	Number.MAX_SAFE_INTEGER,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	"1",
	...OTHER,
];

/** Lists of pins a setup page might send, good and bad. */
export function pinLists(): unknown[] {
	const out: unknown[] = [[], [pin("a-1")], [pin("a-1", 2), pin("a-2", 7)]];
	for (const assetId of PIN_ASSET_IDS) out.push([pin(assetId)]);
	for (const version of PIN_VERSIONS) out.push([pin("a-1", version)]);
	out.push(pins(200));
	out.push(pins(201));
	out.push([...pins(201), pin("a-1")]);
	out.push([pin("a-1"), pin("a-1", 2)]);
	// A failed check inside a pin, with an asset pinned twice.
	out.push([pin("a-1", 0), pin("a-1")]);
	out.push([pin(text(65)), pin(text(65))]);
	// A wrong type or a number that is not whole inside a pin, with an asset pinned twice.
	out.push([pin("a-1", 1.5), pin("a-1")]);
	out.push([pin("a-1", "1"), pin("a-1")]);
	out.push([pin("a-1"), pin("a-1"), null]);
	out.push([{ assetId: "a-1" }]);
	out.push([{ version: 1 }]);
	out.push([{ ...pin("a-1"), extra: "kept out" }]);
	out.push(pin("a-1"));
	out.push(...OTHER);
	return out;
}

export type SetupsCase = { schema: "setup" | "pins"; value: unknown };

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
export function setupsCases(): SetupsCase[] {
	const out: SetupsCase[] = [];
	const setup = () => ({ name: "Standard", description: null, runtimes: ["claude-code"] });
	out.push({ schema: "setup", value: setup() });
	for (const name of PROJECT_NAMES) out.push({ schema: "setup", value: { ...setup(), name } });
	for (const description of PROJECT_DESCRIPTIONS) {
		out.push({ schema: "setup", value: { ...setup(), description } });
	}
	for (const runtimes of RUNTIME_LISTS)
		out.push({ schema: "setup", value: { ...setup(), runtimes } });
	for (const key of ["name", "description", "runtimes"]) {
		const value: Record<string, unknown> = setup();
		delete value[key];
		out.push({ schema: "setup", value });
	}
	out.push({ schema: "setup", value: { ...setup(), extra: "kept out" } });
	out.push({ schema: "setup", value: { name: "", description: 5, runtimes: [] } });
	for (const whole of OTHER) out.push({ schema: "setup", value: whole });
	for (const list of pinLists()) out.push({ schema: "pins", value: list });
	return out;
}
