/**
 * A spending cap as typed, in US dollars: digits with an optional fraction and exponent, nothing else.
 * "+5", "0x10" or "5 $" are not a number here. The panel, the turn check and the cap alerts all read a
 * cap with this one rule, so they never disagree about what was typed.
 */
const DOLLAR_CAP_TEXT = /^(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i;

/** The parts of a cap that reads as a number (whole digits, fraction digits, exponent), or null. */
export function dollarCapParts(
	value: string,
): { whole: string; fraction: string; exponent: string } | null {
	const match = DOLLAR_CAP_TEXT.exec(value.trim());
	if (!match || (!match[1] && !match[2])) return null;
	return { whole: match[1] ?? "", fraction: match[2] ?? "", exponent: match[3] ?? "0" };
}

/**
 * A cap in dollars; null when unset. Anything that is not a non-negative number by the rule above is
 * zero, so a typo refuses spending rather than lifting the cap.
 */
export function dollarCap(value: string | null): number | null {
	if (value === null || value.trim() === "") return null;
	if (!dollarCapParts(value)) return 0;
	const cap = Number(value.trim());
	return Number.isFinite(cap) && cap >= 0 ? cap : 0;
}
