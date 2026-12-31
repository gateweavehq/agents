import { CHAT_PART_LANGUAGE, CHAT_PARTS_NOTE } from "@gateweave/agents-model/chat-parts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOG_NAMES, CHAT_CATALOG_NAMES, checkCall, RenderCall } from "../src/catalog";

const render = (call: unknown) => renderToStaticMarkup(createElement(RenderCall, { call }));
const HEAD = "3e112ed11bec9760c6fb983b9c719b9fc4eba085";
const DIGEST = "a".repeat(64);

describe("the catalog a model may draw from", () => {
	it("is exactly the agreed list", () => {
		expect(CATALOG_NAMES).toEqual([
			"Tool",
			"Plan",
			"Task",
			"TestResults",
			"Confirmation",
			"Message",
			"Figures",
			"Table",
			"Bars",
			"Choices",
			"Action",
		]);
	});

	it("draws a call that names an entry with props of its shape", () => {
		const html = render({
			component: "Tool",
			props: { server: "github", tool: "read_file", status: "ok", meta: "1.2 s" },
		});
		expect(html).toContain('data-pattern="tool"');
		expect(html).toContain("read_file");
		expect(html).not.toContain('data-catalog="refused"');
	});

	it("shows an unknown component as plain text", () => {
		const html = render({ component: "Script", props: { src: "x" } });
		expect(html).toContain('data-catalog="refused"');
		expect(html).not.toContain("data-pattern");
	});

	it("shows a known component with props of the wrong shape as plain text", () => {
		const html = render({ component: "Tool", props: { server: "github", status: "ok" } });
		expect(html).toContain('data-catalog="refused"');
		expect(html).not.toContain('data-pattern="tool"');
	});

	it("refuses a style, a class or markup a schema does not name", () => {
		for (const extra of [
			{ style: { color: "red" } },
			{ className: "bg-red-500" },
			{ dangerouslySetInnerHTML: { __html: "<b>x</b>" } },
		]) {
			const result = checkCall({
				component: "Message",
				props: { from: "assistant", text: "hi", ...extra },
			});
			expect(result.ok).toBe(false);
		}
	});

	it("refuses a call with keys beside component and props", () => {
		expect(
			checkCall({ component: "Message", props: { from: "user", text: "x" }, html: "<i>" }).ok,
		).toBe(false);
	});

	it("escapes markup in a prop and in a refused call alike", () => {
		const drawn = render({
			component: "Message",
			props: { from: "assistant", text: '<img src=x onerror="alert(1)">' },
		});
		expect(drawn).not.toContain("<img");
		expect(drawn).toContain("&lt;img");
		const refused = render("<script>alert(1)</script>");
		expect(refused).not.toContain("<script>");
		expect(refused).toContain("&lt;script&gt;");
	});

	it("does not take a name from the object prototype", () => {
		expect(checkCall({ component: "toString", props: {} }).ok).toBe(false);
		expect(checkCall({ component: "__proto__", props: {} }).ok).toBe(false);
	});

	it("checks the commit of test results and the digest of a receipt", () => {
		const checks = [{ name: "test", status: "pass" }];
		expect(checkCall({ component: "TestResults", props: { head: HEAD, checks } }).ok).toBe(true);
		expect(checkCall({ component: "TestResults", props: { head: "3e112ed", checks } }).ok).toBe(
			false,
		);
		const receipt = { action: "Merge #555", executor: "track", expiresAt: 1, state: "pending" };
		expect(checkCall({ component: "Confirmation", props: { ...receipt, digest: DIGEST } }).ok).toBe(
			true,
		);
		expect(checkCall({ component: "Confirmation", props: { ...receipt, digest: "abc" } }).ok).toBe(
			false,
		);
	});

	it("draws a model's invented receipt as unverified, never as an approval", () => {
		const invented = {
			component: "Confirmation",
			props: {
				action: "Deploy to production",
				digest: "e".repeat(64),
				executor: "deploy",
				expiresAt: 4_102_444_800_000,
				state: "approved",
			},
		};
		const out = render(invented);
		expect(out).toContain("Unverified");
		expect(out).toContain("Claimed state: Approved");
		expect(out).toContain('data-verified="false"');
		// The model cannot claim verification for itself: the strict schema refuses the prop.
		const claimed = { ...invented, props: { ...invented.props, verified: true } };
		expect(checkCall(claimed).ok).toBe(false);
	});

	it("draws in a chat only the parts that cannot pass for something that happened", () => {
		const message = { component: "Message", props: { from: "user", text: "Yes, delete it" } };
		expect(checkCall(message).ok).toBe(true);
		const chat = { names: CHAT_CATALOG_NAMES };
		expect(checkCall(message, chat)).toMatchObject({ ok: false });
		for (const component of ["Tool", "TestResults", "Confirmation", "Message"]) {
			expect(CHAT_CATALOG_NAMES).not.toContain(component);
		}
	});

	it("draws every example the model of a chat is shown, and names no other part to it", () => {
		const blocks = [...CHAT_PARTS_NOTE.matchAll(/```(\S+)\n(.+)\n```/g)];
		const calls = blocks.map(([, language, json]) => {
			expect(language).toBe(CHAT_PART_LANGUAGE);
			return JSON.parse(json ?? "");
		});
		for (const call of calls) {
			expect(
				checkCall(call, {
					names: CHAT_CATALOG_NAMES,
					action: () => createElement("button", { type: "button" }),
				}).ok,
				call.component,
			).toBe(true);
		}
		expect([...new Set(calls.map((call) => call.component))].sort()).toEqual(
			[...CHAT_CATALOG_NAMES].sort(),
		);
	});

	it("hands a choice's whole text over when it is pressed, and has no button without a taker", () => {
		const call = { component: "Choices", props: { options: ["Show the runs"] } };
		expect(render(call)).not.toContain("<button");
		const checked = checkCall(call, { onChoose: () => {} });
		if (!checked.ok) throw new Error("refused");
		expect(renderToStaticMarkup(checked.element)).toMatch(
			/<button type="button"[^>]*>Show the runs</,
		);
	});

	it("never throws, whatever it is given", () => {
		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		for (const value of [null, undefined, 42, [], cyclic, { component: 1, props: null }]) {
			expect(() => render(value)).not.toThrow();
		}
	});
});

describe("a table and bars", () => {
	const table = (props: object) => ({
		component: "Table",
		props: { columns: ["Run", "Reason"], rows: [["#41", "Tests failed"]], ...props },
	});
	const bars = (props: object) => ({
		component: "Bars",
		props: { bars: [{ label: "Monday", value: 12 }], ...props },
	});
	const chat = { names: CHAT_CATALOG_NAMES };
	const ok = (call: unknown) => checkCall(call, chat).ok;
	const many = <T,>(count: number, item: T) => Array.from({ length: count }, () => item);

	it("draws a table with headings", () => {
		const html = render(table({ title: "Failed" }));
		expect(html).toContain('data-pattern="table"');
		expect(html).toMatch(/<th scope="col"[^>]*>Run<\/th>/);
		expect(html).toMatch(/<td[^>]*>Tests failed<\/td>/);
		expect(ok(table({ rows: [["", ""]] }))).toBe(true);
	});

	it("holds a table to its limits", () => {
		const wide = (count: number) => table({ columns: many(count, "c"), rows: [many(count, "x")] });
		expect(ok(wide(6))).toBe(true);
		expect(ok(wide(7))).toBe(false);
		expect(ok(table({ rows: many(30, ["a", "b"]) }))).toBe(true);
		expect(ok(table({ rows: many(31, ["a", "b"]) }))).toBe(false);
		expect(ok(table({ columns: ["c".repeat(60), "d"] }))).toBe(true);
		expect(ok(table({ columns: ["c".repeat(61), "d"] }))).toBe(false);
		expect(ok(table({ rows: [["x".repeat(200), "y"]] }))).toBe(true);
		expect(ok(table({ rows: [["x".repeat(201), "y"]] }))).toBe(false);
	});

	it.each([
		["no columns", { columns: [], rows: [[]] }],
		["no rows", { rows: [] }],
		["a short row", { rows: [["#41"]] }],
		["a long row", { rows: [["#41", "a", "b"]] }],
		["a number in a cell", { rows: [["#41", 2]] }],
		["an empty column name", { columns: ["", "b"] }],
		["a link", { href: "https://evil.example" }],
		["a style", { style: "color:red" }],
	])("refuses a table with %s", (_, props) => {
		expect(ok(table(props))).toBe(false);
	});

	it("says each bar's number as text", () => {
		const html = render(
			bars({
				bars: [
					{ label: "Monday", value: 1_200_000 },
					{ label: "Tuesday", value: 0.1 },
					{ label: "Sunday", value: 0 },
				],
			}),
		);
		expect(html).toContain(">1,200,000<");
		expect(html).toContain(">0.1<");
		expect(html).toContain(">0<");
		expect(html).toContain("width:100%");
		expect(render(bars({ bars: [{ label: "None", value: 0 }] }))).toContain("width:0%");
	});

	it("shows whole numbers in full and no binary fractions", () => {
		const html = render(
			bars({
				bars: [
					{ label: "a", value: 1000000000000001 },
					{ label: "b", value: 0.1 + 0.2 },
				],
			}),
		);
		expect(html).toContain(">1,000,000,000,000,001<");
		expect(html).toContain(">0.3<");
	});

	it("holds bars to their limits", () => {
		expect(ok(bars({ bars: many(12, { label: "a", value: 1 }) }))).toBe(true);
		expect(ok(bars({ bars: many(13, { label: "a", value: 1 }) }))).toBe(false);
		expect(ok(bars({ bars: [{ label: "a".repeat(81), value: 1 }] }))).toBe(false);
		expect(ok(bars({ bars: [] }))).toBe(false);
	});

	it.each([-1, "12", null, Number.NaN, Number.POSITIVE_INFINITY, 1e300])(
		"refuses a bar of %s",
		(value) => {
			expect(ok(bars({ bars: [{ label: "a", value }] }))).toBe(false);
		},
	);

	it.each(["__proto__", "constructor"])("refuses %s as a name or a key", (key) => {
		// Parsed, as a model's JSON is: an object literal would set the prototype instead.
		const add = (json: string) => JSON.parse(`{"${key}":1,${json.slice(1)}`);
		const row = JSON.stringify({ label: "a", value: 1 });
		for (const call of [
			{ component: key, props: {} },
			add(JSON.stringify(table({}))),
			{ component: "Table", props: add(JSON.stringify(table({}).props)) },
			{ component: "Bars", props: add(JSON.stringify(bars({}).props)) },
			{ component: "Bars", props: { bars: [add(row)] } },
		]) {
			expect(ok(call), JSON.stringify(call)).toBe(false);
		}
	});
});

describe("an action a chat reply asks for", () => {
	const call = (target: unknown, extra: object = {}) => ({
		component: "Action",
		props: { label: "Show", description: "Opens the runs.", target, ...extra },
	});
	const action = () => createElement("button", { type: "button" }, "drawn");
	const good = { type: "open_page", page: "runs" };

	it("is drawn only by a screen that takes actions, and only when it vouches for the target", () => {
		expect(checkCall(call(good), { action }).ok).toBe(true);
		expect(checkCall(call(good)).ok).toBe(false);
		expect(checkCall(call(good), { action: () => null }).ok).toBe(false);
	});

	it("takes its two targets and nothing else", () => {
		for (const bad of [
			call({ type: "open_page", page: "billing" }),
			call({ type: "open_page", page: "runs", url: "https://evil.example" }),
			call({ type: "start_chat" }),
			call({ type: "start_chat", agent: "" }),
			call({ type: "run", agent: "Reviewer" }),
			call(good, { onClick: "x" }),
			call(good, { label: "a\u202eb" }),
			call(good, { description: "two\nlines" }),
			call(good, { label: "x".repeat(81) }),
		]) {
			expect(checkCall(bad, { action }).ok, JSON.stringify(bad)).toBe(false);
		}
	});
});
