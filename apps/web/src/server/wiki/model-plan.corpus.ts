/** Plans as a model might write them, for the test that reads them as zod did. */

const OTHER: unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const PAGE = { title: "Overview", purpose: "What it is", parent: null, files: ["README.md"] };

export const MODEL_PLANS: unknown[] = [
	{ pages: [PAGE] },
	{ pages: [{ title: "Overview" }] },
	{ pages: [{ files: ["a"], title: "T", purpose: "p", parent: "Overview" }] },
	{ pages: [PAGE, { title: "Second", parent: "Overview" }], repo_notes: ["x"] },
	{ pages: [{ ...PAGE, extra: 1 }] },
	{ pages: [] },
	{ pages: [{}] },
	{ pages: [{ title: "" }] },
	...OTHER.map((title) => ({ pages: [{ title }] })),
	...OTHER.map((purpose) => ({ pages: [{ title: "T", purpose }] })),
	...OTHER.map((parent) => ({ pages: [{ title: "T", parent }] })),
	...OTHER.map((files) => ({ pages: [{ title: "T", files }] })),
	{ pages: [{ title: "T", files: ["a", 5] }] },
	{ pages: [{ title: "T", files: ["a", null] }] },
	{ pages: [PAGE, 5] },
	{ pages: [PAGE, null] },
	{ pages: { 0: PAGE } },
	{},
	...OTHER,
];
