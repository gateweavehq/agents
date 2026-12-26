/**
 * Track's answers, a Mail turn's tool arguments and tools' metadata. What zod kept of each, in what
 * key order, was recorded on the parent of the commit that moved these readers to Valibot (AGT-391)
 * in tool-readers.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];

export const MAIL_SCOPE = { mailboxId: "mbx_1", messageId: "msg_1" } as const;

const workspace = { slug: "gateweave", role: "agent", name: "Gateweave" };
const you = {
	id: "165df7b5-364b-483e-86e9-847bef7974cb",
	name: "Pipeline",
	role: "agent",
	email: "x",
};
const argumentsBase = { mailbox: "mbx_1", messageId: "msg_1" };

export const TOOL_INPUTS = {
	trackWorkspaces: [
		{ workspaces: [workspace] },
		{ workspaces: [] },
		{ workspaces: [workspace, { slug: "b", role: "member" }] },
		{ workspaces: [{ slug: "", role: "agent" }] },
		{ workspaces: [{ slug: "😀", role: "" }] },
		{ workspaces: [{ slug: 5, role: "agent" }] },
		{ workspaces: [{ slug: "a" }] },
		{ workspaces: [{ role: "agent" }] },
		{ workspaces: [null] },
		{ workspaces: "x" },
		{ workspaces: null },
		{ workspaces: [workspace], extra: 1 },
		...OTHER,
	],
	trackYou: [
		{ you },
		{ you: { ...you, id: "" } },
		{ you: { ...you, id: "a".repeat(64) } },
		{ you: { ...you, id: "a".repeat(65) } },
		{ you: { ...you, id: "😀".repeat(32) } },
		{ you: { ...you, id: "😀".repeat(33) } },
		{ you: { ...you, id: "😀".repeat(64) } },
		{ you: { ...you, id: "😀".repeat(65) } },
		{ you: { ...you, id: 5 } },
		{ you: { ...you, name: "" } },
		{ you: { ...you, name: null } },
		{ you: { ...you, role: undefined } },
		{ you: { id: "a", name: "n" } },
		{ you: null },
		{ you, workspace: "x" },
		...OTHER,
	],
	closedReadMetadata: [
		{ annotations: { readOnlyHint: true, openWorldHint: false } },
		{ annotations: { readOnlyHint: true, openWorldHint: false, title: "Read" }, other: 1 },
		{ annotations: { readOnlyHint: true, openWorldHint: true } },
		{ annotations: { readOnlyHint: false, openWorldHint: false } },
		{ annotations: { readOnlyHint: true } },
		{ annotations: { openWorldHint: false } },
		{ annotations: { readOnlyHint: "true", openWorldHint: false } },
		{ annotations: { readOnlyHint: 1, openWorldHint: 0 } },
		{ annotations: null },
		...OTHER,
	],
	readEmail: [
		argumentsBase,
		{ ...argumentsBase, draftId: "msg_1" },
		{ ...argumentsBase, text: "x" },
		{ ...argumentsBase, mailbox: "mbx_2" },
		{ ...argumentsBase, messageId: "msg_2" },
		{ mailbox: "mbx_1" },
		{ messageId: "msg_1" },
		{ ...argumentsBase, mailbox: undefined },
		...OTHER,
	],
	reply: [
		{ ...argumentsBase, text: "Thanks" },
		{ ...argumentsBase, text: "" },
		{ ...argumentsBase, text: "Thanks", draftId: "msg_1" },
		{ ...argumentsBase, text: "Thanks", draftId: undefined },
		{ ...argumentsBase, text: "Thanks", draftId: "msg_2" },
		{ ...argumentsBase, text: "Thanks", draftId: null },
		{ draftId: "msg_1", text: "Thanks", ...argumentsBase },
		{ text: "Thanks", messageId: "msg_1", mailbox: "mbx_1" },
		{ ...argumentsBase, text: 5 },
		{ ...argumentsBase },
		{ ...argumentsBase, text: "Thanks", cc: "a@example.com" },
		{ ...argumentsBase, text: "Thanks", mailbox: "mbx_2" },
		...OTHER,
	],
} satisfies Record<string, readonly unknown[]>;

export type ToolInput = keyof typeof TOOL_INPUTS;
