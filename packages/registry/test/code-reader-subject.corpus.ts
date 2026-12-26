/**
 * Values the registry might be handed as a code reader. What zod's `codeReaderSubject`
 * (code-readers.ts) made of each (the value, or the message of the ZodError .parse threw) was
 * recorded on the parent of the commit that added this file (AGT-391) in code-reader-subject.cases.json, in this order.
 */
export const CODE_READER_SUBJECTS: readonly unknown[] = [
	"member:u-1",
	"agent:a_1",
	"member:ABC-xyz_09",
	`member:${"x".repeat(100)}`,
	`member:${"x".repeat(101)}`,
	"member:",
	"agent:",
	"user:u-1",
	"Member:u-1",
	"member:u 1",
	"member:u.1",
	"member:u-1\n",
	" member:u-1",
	"member:u-1:extra",
	"member:\u00e9",
	"agent:a\u{1F600}",
	"",
	"member",
	null,
	undefined,
	1,
	true,
	["member:u-1"],
	{},
];
