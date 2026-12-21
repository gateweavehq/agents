import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Confirmation, Plan, Subagent, TestResults, Tool } from "../src";

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

describe("the patterns", () => {
	it("say a tool call's status in words, not only by color", () => {
		const out = html(
			createElement(Tool, { server: "github", tool: "read_file", status: "refused" }),
		);
		expect(out).toContain("Refused");
		expect(out).toContain('data-status="error"');
	});

	it("open a subagent from a button that says whether it is open and what it controls", () => {
		const closed = html(
			<Subagent name="Code reviewer" open={false} onOpenChange={() => {}}>
				inside
			</Subagent>,
		);
		expect(closed).toMatch(/<button[^>]*aria-expanded="false"/);
		expect(closed).not.toContain("inside");
		const open = html(
			<Subagent name="Code reviewer" open={true} onOpenChange={() => {}}>
				inside
			</Subagent>,
		);
		expect(open).toMatch(/<button[^>]*aria-expanded="true"/);
		const controls = open.match(/aria-controls="([^"]+)"/)?.[1];
		expect(controls).toBeTruthy();
		expect(open).toContain(`id="${controls}"`);
		expect(open).toContain("inside");
	});

	it("list a plan's steps in order with their status in words", () => {
		const out = html(
			createElement(Plan, {
				title: "Ship it",
				steps: [
					{ label: "Test", status: "ok" },
					{ label: "Deploy", status: "pending" },
				],
			}),
		);
		expect(out).toMatch(/<ol/);
		expect(out.indexOf("Test")).toBeLessThan(out.indexOf("Deploy"));
		expect(out).toContain("Not started");
	});

	it("count failed checks", () => {
		const out = html(
			createElement(TestResults, {
				head: "a".repeat(40),
				checks: [
					{ name: "unit", status: "pass" },
					{ name: "e2e", status: "fail" },
				],
			}),
		);
		expect(out).toContain("1 of 2 failed.");
	});

	it("show a receipt without any control that approves", () => {
		const out = html(
			createElement(Confirmation, {
				action: "Merge #555",
				digest: "b".repeat(64),
				executor: "track",
				expiresAt: 120_000,
				state: "pending",
				now: 0,
			}),
		);
		expect(out).not.toMatch(/<button|<form|<input/);
		expect(out).toContain('aria-live="polite"');
		expect(out).toContain("120 seconds left to approve");
		expect(out).toContain("b".repeat(64));
	});

	it("call a pending receipt past its time expired", () => {
		const out = html(
			createElement(Confirmation, {
				action: "Merge #555",
				digest: "b".repeat(64),
				executor: "track",
				expiresAt: 1_000,
				state: "pending",
				now: 5_000,
			}),
		);
		expect(out).toContain("Expired before anyone answered");
		expect(out).not.toContain("aria-live");
	});
});
