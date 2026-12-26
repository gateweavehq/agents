/**
 * What owners and admins paste as a model provider's key, and type as the spending caps, and the
 * name a saved key records. What zod's providerKeyInput, modelKeyCapsInput and the registry's
 * check of that name made of each (their problems, or the value kept)
 * was recorded on the parent of the commit that added this file (AGT-391) in
 * provider-keys.cases.json, in this order. The web forms that hold one reuse these.
 */
import { KEYED_PROVIDERS } from "../src/vocabulary";

const EMOJI = "\u{1F600}";
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];

export const KEY_PROVIDERS: readonly unknown[] = [
	...KEYED_PROVIDERS,
	"workers-ai",
	"Anthropic",
	" openai",
	"",
	...OTHER,
];

export const KEYS: readonly unknown[] = [
	"sk-abcdefgh",
	"sk-abcdefg",
	"abcdefgh",
	"abcdefg",
	"  sk-abcdefgh  ",
	"sk-abcdefgh\n",
	"\tsk-abcdefgh\r\n",
	"  abcdefg  ",
	"sk-abc defgh",
	"sk-abc\u00a0defgh",
	"sk-abcdéfgh",
	`sk-abcdefgh${EMOJI}`,
	"sk-abc\u0000defgh",
	"sk-abc\u007fdefgh",
	"!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
	"a".repeat(1000),
	"a".repeat(1001),
	` ${"a".repeat(1000)} `,
	`${"a".repeat(999)} `,
	`${"a".repeat(1000)}${EMOJI}`,
	"é".repeat(8),
	"",
	" ",
	"\n",
	...OTHER,
];

export const CAPS: readonly unknown[] = [
	"",
	"10",
	"  10  ",
	"12.50",
	"abc",
	"-5",
	"1e3",
	" ",
	"\n",
	"9".repeat(100),
	"9".repeat(101),
	` ${"9".repeat(100)} `,
	EMOJI.repeat(50),
	EMOJI.repeat(51),
	...OTHER,
];

export const ADDED_BY: readonly unknown[] = [
	"Yiğit",
	"someone@example.com",
	"  Ada  ",
	"",
	" ",
	"\n",
	"a".repeat(200),
	"a".repeat(201),
	` ${"a".repeat(200)} `,
	EMOJI.repeat(200),
	EMOJI.repeat(201),
	...OTHER,
];

const own = (): unknown[] => [null, undefined, true, 5, "5", [], {}, Number.NaN];

export type ProviderKeyCase = {
	schema: "providerKey" | "modelKeyCaps" | "addedBy";
	value: unknown;
};

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
export function providerKeyCases(): ProviderKeyCase[] {
	const out: ProviderKeyCase[] = [];
	const key = () => ({ provider: "anthropic", key: "sk-abcdefgh" });
	const caps = () => ({ daily: "10", monthly: "100" });
	out.push({ schema: "providerKey", value: key() });
	for (const provider of KEY_PROVIDERS)
		out.push({ schema: "providerKey", value: { ...key(), provider } });
	for (const k of KEYS) out.push({ schema: "providerKey", value: { ...key(), key: k } });
	out.push({ schema: "providerKey", value: { key: "sk-abcdefgh" } });
	out.push({ schema: "providerKey", value: { provider: "openai" } });
	out.push({ schema: "providerKey", value: { ...key(), extra: "kept out" } });
	out.push({ schema: "providerKey", value: { provider: 5, key: "abc def" } });
	for (const whole of own()) out.push({ schema: "providerKey", value: whole });
	out.push({ schema: "modelKeyCaps", value: caps() });
	for (const daily of CAPS) out.push({ schema: "modelKeyCaps", value: { ...caps(), daily } });
	for (const monthly of CAPS) out.push({ schema: "modelKeyCaps", value: { ...caps(), monthly } });
	out.push({ schema: "modelKeyCaps", value: { monthly: "100" } });
	out.push({ schema: "modelKeyCaps", value: { daily: "10" } });
	out.push({ schema: "modelKeyCaps", value: { ...caps(), extra: "kept out" } });
	out.push({ schema: "modelKeyCaps", value: { daily: 5, monthly: "9".repeat(101) } });
	for (const whole of own()) out.push({ schema: "modelKeyCaps", value: whole });
	for (const name of ADDED_BY) out.push({ schema: "addedBy", value: name });
	return out;
}
