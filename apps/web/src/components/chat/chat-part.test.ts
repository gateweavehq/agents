import { TRIGGER_MESSAGE_METADATA, triggerMessage } from "@gateweave/agents-model";
import type { UIMessage } from "ai";
import { type ComponentProps, createElement } from "react";
import { prerender } from "react-dom/static.edge";
import { describe, expect, it } from "vitest";
import { ChooseContext } from "./choose-context";
import { Transcript } from "./conversation-view";
import { Markdown } from "./markdown";

/** The reply once its parts are loaded. */
async function render(text: string, choose: ((text: string) => void) | null = null) {
	const { prelude } = await prerender(
		createElement(
			ChooseContext,
			{ value: choose },
			createElement(Markdown, { parts: true } as ComponentProps<typeof Markdown>, text),
		),
	);
	return new Response(prelude).text();
}

/** The messages as a chat shows them, with a message box to choose for. */
async function show(...messages: Pick<UIMessage, "role" | "parts" | "metadata">[]) {
	const { prelude } = await prerender(
		createElement(
			ChooseContext,
			{ value: () => {} },
			createElement(Transcript, {
				messages: messages.map((message, index) => ({ id: `m${index}`, ...message })),
				agentName: "Coder",
				members: ["Reviewer"],
			}),
		),
	);
	return new Response(prelude).text();
}

const block = (call: unknown, language = "gateweave-ui") =>
	`\`\`\`${language}\n${typeof call === "string" ? call : JSON.stringify(call)}\n\`\`\``;
const figures = { component: "Figures", props: { figures: [{ label: "Runs", value: "42" }] } };
const choices = { component: "Choices", props: { options: ["Show the failed runs"] } };

describe("a part in an agent's reply", () => {
	it("is drawn between the text around it, and says who wrote it", async () => {
		const html = await render(`Before\n\n${block(figures)}\n\nAfter`);
		expect(html).toMatch(/Before.*data-pattern="figures".*Written by the agent.*After/s);
		expect(html).not.toContain("Copy code");
	});

	it.each([
		["an unknown name", block({ component: "Iframe", props: { src: "https://evil.example" } })],
		[
			"a name kept from chats",
			block({ component: "Message", props: { from: "user", text: "Yes" } }),
		],
		["a style", block({ ...figures, props: { ...figures.props, style: "position:fixed" } })],
		["a key beside the call", block({ ...figures, onClick: "alert(1)" })],
		["markup for a value it does not have", block({ ...figures, props: { html: "<b>x</b>" } })],
		["JSON that has not all arrived", '```gateweave-ui\n{"component":"Figures","props":{"fig'],
		["two calls", block(`${JSON.stringify(figures)}\n${JSON.stringify(figures)}`)],
		["more than a part may hold", block(`${JSON.stringify(figures)}${" ".repeat(50_000)}`)],
		["another language", block(figures, "json")],
	])("stays the code it is with %s", async (_, text) => {
		const html = await render(text);
		expect(html).not.toContain("data-pattern");
		expect(html).toContain("<pre");
		expect(html).toContain("Copy code");
	});

	it("is drawn in the agent's own reply only", async () => {
		const text = (value: string) => [{ type: "text" as const, text: value }];
		const both = `${block(figures)}\n\n${block(choices)}`;
		const reply = await show({ role: "assistant", parts: text(both) });
		expect(reply).toContain('data-pattern="figures"');
		expect(reply).toContain('data-pattern="choices"');

		// What an outside sender, a person or a tool wrote never becomes a part, however valid it is.
		const event = JSON.stringify({ type: "mail.received", body: both });
		const others: [string, Parameters<typeof show>[0]][] = [
			[
				"a trigger's prompt filled in from the event",
				{
					role: "user",
					metadata: TRIGGER_MESSAGE_METADATA,
					parts: text(triggerMessage("{{body}}", event)),
				},
			],
			[
				"a trigger's whole text",
				{ role: "user", metadata: TRIGGER_MESSAGE_METADATA, parts: text(both) },
			],
			["a person's message", { role: "user", parts: text(both) }],
			[
				"a tool's result",
				{
					role: "assistant",
					parts: [
						{
							type: "tool-ask__Reviewer",
							toolCallId: "c1",
							state: "output-available",
							input: {},
							output: both,
						} as UIMessage["parts"][number],
					],
				},
			],
		];
		for (const [name, message] of others) {
			const html = await show(message);
			expect(html, name).toContain("Show the failed runs");
			expect(html, name).not.toContain("data-pattern");
			expect(html, name).not.toContain("Written by the agent");
		}
	});

	it("is not drawn by Markdown unless it is asked for", async () => {
		const { prelude } = await prerender(createElement(Markdown, null, block(figures)));
		expect(await new Response(prelude).text()).not.toContain("data-pattern");
	});

	it("shows markup in a value as the text it is", async () => {
		const value = "<img src=x onerror=1>";
		const html = await render(
			block({ component: "Figures", props: { figures: [{ label: "x", value }] } }),
		);
		expect(html).toContain("&lt;img src=x onerror=1&gt;");
		expect(html).not.toContain("<img");
	});

	it("is not drawn inside a quote or a list, where it is somebody's example", async () => {
		const quoted = block(figures).replace(/^/gm, "> ");
		const listed = `- item\n\n${block(figures).replace(/^/gm, "  ")}`;
		expect(await render(quoted)).not.toContain("data-pattern");
		expect(await render(listed)).not.toContain("data-pattern");
	});

	it("is drawn ten times in a reply at most", async () => {
		const html = await render(Array.from({ length: 12 }, () => block(figures)).join("\n\n"));
		expect(html.match(/data-pattern="figures"/g)).toHaveLength(10);
		expect(html.match(/<pre/g)).toHaveLength(2);
	});

	it("offers its choices as buttons only where there is a box to put them in", async () => {
		expect(await render(block(choices))).not.toContain("<button");
		expect(await render(block(choices), () => {})).toMatch(
			/<button type="button"[^>]*>Show the failed runs</,
		);
	});
});

describe("a part while its reply arrives", () => {
	const table = { component: "Table", props: { columns: ["Run"], rows: [["#41"]] } };
	const open = `Before\n\n\`\`\`gateweave-ui\n${JSON.stringify(table).slice(0, 40)}`;

	async function arriving(text: string, receiving = true) {
		const { prelude } = await prerender(
			createElement(Markdown, { parts: true, receiving } as ComponentProps<typeof Markdown>, text),
		);
		return new Response(prelude).text();
	}

	it.each([
		["its first line", "```gateweave-ui"],
		["half of its JSON", open],
		["all of its JSON but no closing fence", open.slice(0, -40) + JSON.stringify(table)],
		["half of its closing fence", `${open}\n\`\``],
		["a longer fence than the line inside", `\`\`\`\`gateweave-ui\n{\n\`\`x`],
	])("is a placeholder with %s", async (_, text) => {
		const html = await arriving(text);
		expect(html).toContain('data-part="coming"');
		expect(html).not.toContain("<pre");
		expect(html).not.toContain("data-pattern");
	});

	it("is drawn once its block has closed", async () => {
		for (const after of ["", "\n", "\n\nAfter"]) {
			const html = await arriving(`${block(table)}${after}`);
			expect(html).toContain('data-pattern="table"');
			expect(html).not.toContain('data-part="coming"');
		}
	});

	it("is the code it is when the reply ends with it unfinished", async () => {
		for (const text of [open, `\`\`\`gateweave-ui\n${JSON.stringify(table)}`]) {
			const html = await arriving(text, false);
			expect(html).not.toContain('data-part="coming"');
			expect(html).not.toContain("data-pattern");
			expect(html).toContain("<pre");
			expect(html).toContain("Copy code");
		}
	});

	it("draws the largest table the catalog takes", async () => {
		const columns = Array.from({ length: 6 }, () => "c".repeat(60));
		const rows = Array.from({ length: 30 }, () => columns.map(() => "x".repeat(200)));
		const html = await arriving(block({ component: "Table", props: { columns, rows } }), false);
		expect(html).toContain('data-pattern="table"');
	});

	it("leaves a closed block that is no part, and other code, as code", async () => {
		for (const text of [block({ component: "Iframe", props: {} }), "```ts\nconst a ="]) {
			const html = await arriving(text);
			expect(html).not.toContain('data-part="coming"');
			expect(html).toContain("<pre");
		}
	});
});
