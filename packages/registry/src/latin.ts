/**
 * Latin letters that NFKD does not take apart into a base letter and a mark, so a name made from
 * them lost them: "Işık Yazılım" became is-k-yaz-l-m, "Đặng" ang, "Straße" stra-e. The same map as
 * apps/web/src/lib/slug.ts.
 */
const LETTERS: Record<string, string> = {
	ı: "i",
	đ: "d",
	Đ: "d",
	ð: "d",
	Ð: "d",
	ß: "ss",
	ẞ: "ss",
	ø: "o",
	Ø: "o",
	ł: "l",
	Ł: "l",
	æ: "ae",
	Æ: "ae",
	œ: "oe",
	Œ: "oe",
	þ: "th",
	Þ: "th",
};

/** The Latin letters of a name without their marks, for a file or branch name. */
export function latinLetters(name: string): string {
	return name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.replace(/[ıđĐðÐßẞøØłŁæÆœŒþÞ]/g, (letter) => LETTERS[letter] ?? letter);
}
