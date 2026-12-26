/**
 * What Track might deliver to a trigger. What zod kept of each, or that it refused it, was recorded
 * on the parent of the commit that moved this reader to Valibot (AGT-391) in track-event.cases.json,
 * in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const LONE = "\uD800";
const EMOJI = "\u{1F600}";
const IDS: readonly unknown[] = [
	"i",
	"",
	"x".repeat(64),
	"x".repeat(65),
	EMOJI.repeat(32),
	EMOJI.repeat(33),
	5,
	null,
	undefined,
];

const workspace = { id: "w1", slug: "gateweave", name: "Gateweave" };
const issue = {
	id: "i1",
	key: "AGT-391",
	teamId: "t1",
	url: "https://track.gateweave.com/gateweave/issue/AGT-391",
	title: "x",
};
const event = { type: "issue.created", data: { workspace, issue, actor: {} }, id: "e" };

export const TRACK_EVENTS: readonly unknown[] = [
	event,
	{ ...event, extra: 1 },
	...[
		"issue.created",
		"issue.updated",
		"comment.created",
		"comment.updated",
		"Issue.created",
		"",
		5,
		null,
		undefined,
	].map((type) => ({ ...event, type })),
	{ ...event, data: null },
	{ ...event, data: { issue } },
	{ ...event, data: { workspace } },
	...IDS.map((id) => ({ ...event, data: { workspace: { ...workspace, id }, issue } })),
	...[
		"s",
		"",
		"x".repeat(100),
		"x".repeat(101),
		EMOJI.repeat(50),
		EMOJI.repeat(51),
		`a${LONE}b`,
		`${LONE}`,
		"\uDC00x",
		5,
		null,
		undefined,
	].map((slug) => ({ ...event, data: { workspace: { ...workspace, slug }, issue } })),
	...IDS.map((id) => ({ ...event, data: { workspace, issue: { ...issue, id } } })),
	...IDS.map((teamId) => ({ ...event, data: { workspace, issue: { ...issue, teamId } } })),
	...[
		"A-1",
		"AGT-391",
		"AGT-0",
		"AGT-01",
		"agt-1",
		"A1-2",
		"-1",
		"AGT-",
		"AGT-1 ",
		` AGT-1`,
		`${"A".repeat(61)}-12`,
		`${"A".repeat(62)}-12`,
		"",
		5,
		null,
		undefined,
	].map((key) => ({ ...event, data: { workspace, issue: { ...issue, key } } })),
	...[
		"https://track.gateweave.com/x",
		"  https://track.gateweave.com/x  ",
		"https://track.gateweave.com/a\tb\nc",
		"http://x",
		"mailto:a@b",
		"javascript:alert(1)",
		"x:",
		"/relative",
		"track.gateweave.com",
		"",
		"   ",
		5,
		null,
		undefined,
	].map((url) => ({ ...event, data: { workspace, issue: { ...issue, url } } })),
	...OTHER,
];
