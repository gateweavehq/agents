/**
 * How an agent's chat reply names a part for the screen to draw (WEB-328): a code block in this
 * language, holding one call to the catalog in `packages/ui`. It is ordinary Markdown, so a screen
 * that does not know it, or refuses the call, shows the block as code.
 */
export const CHAT_PART_LANGUAGE = "gateweave-ui";

const part = (component: string, props: unknown) =>
	`\`\`\`${CHAT_PART_LANGUAGE}\n${JSON.stringify({ component, props })}\n\`\`\``;

/**
 * What the model of a chat with a person is told of the parts. `packages/ui` tests that each
 * example here is one the catalog draws.
 */
export const CHAT_PARTS_NOTE = [
	`The person reads your reply in a chat that shows Markdown. Where it says something more clearly than text, you may add a part: a code block in the language ${CHAT_PART_LANGUAGE} with one JSON object, at the top level of the reply. Most replies need none. The parts are:`,
	`Figures, a few numbers or short facts (at most 8):\n${part("Figures", { title: "This week", figures: [{ label: "Runs", value: "42", note: "3 failed" }] })}`,
	`Table, rows of plain text under column names (at most 6 columns and 30 rows, one cell for each column in every row):\n${part("Table", { title: "Failed runs", columns: ["Run", "Reason"], rows: [["#41", "Tests failed"]] })}`,
	`Bars, numbers to compare, none below zero (at most 12):\n${part("Bars", { title: "Runs per day", bars: [{ label: "Monday", value: 12 }] })}`,
	`Plan, the steps of some work, each pending, running, ok, error or refused:\n${part("Plan", { title: "Release", steps: [{ label: "Run the tests", status: "pending" }] })}`,
	`Task, a heading with details that stay closed until opened:\n${part("Task", { title: "Files I read", items: ["src/pay.ts"] })}`,
	`Choices, what the person may want to say next (at most 5). Choosing one only puts its text in their message box:\n${part("Choices", { options: ["Show me the failed runs"] })}`,
	"Use only these names and keys. Never put a secret in a part, and say in the text whatever the person must not miss.",
].join("\n\n");
