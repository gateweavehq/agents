import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	Confirmation,
	Plan,
	STATUS_WORDS,
	STEP_STATUSES,
	Subagent,
	TestResults,
	Tool,
} from "../src";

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
				verified: true,
				now: 0,
			}),
		);
		expect(out).toContain("Waiting for a person to approve");
		expect(out).not.toContain("Unverified");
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
				verified: true,
				now: 5_000,
			}),
		);
		expect(out).toContain("Expired before anyone answered");
		expect(out).not.toContain("aria-live");
	});

	it("say neither pending nor expired on the server when no trusted time is given", () => {
		// Rendered on the server with the real clock's time, a minute before it expires.
		const out = html(
			createElement(Confirmation, {
				action: "Merge #555",
				digest: "b".repeat(64),
				executor: "track",
				expiresAt: Date.now() + 60_000,
				state: "pending",
				verified: true,
			}),
		);
		expect(out).toContain("Checking whether it is still open");
		expect(out).not.toContain("Expired");
		expect(out).not.toContain("seconds left");
	});

	it("name the executor allowed to redeem, never claim a redemption", () => {
		for (const state of ["pending", "approved", "refused", "expired"] as const) {
			const out = html(
				createElement(Confirmation, {
					action: "Merge #555",
					digest: "b".repeat(64),
					executor: "track",
					expiresAt: 1_000,
					state,
					verified: true,
					now: 0,
				}),
			);
			expect(out).toContain("Executor allowed to redeem it");
			expect(out).not.toContain("Redeemed by");
		}
	});

	it("keep every step of a plan readable, and pulse none", () => {
		const steps = STEP_STATUSES.map((status) => ({ label: status, status }));
		const out = html(createElement(Plan, { title: "Release", steps }));
		expect([...out.matchAll(/data-status="(\w+)"/g)].map(([, status]) => status)).toEqual([
			"error",
			"error",
		]);
		for (const status of STEP_STATUSES) expect(out).toContain(STATUS_WORDS[status]);
	});

	it("label a receipt no one verified, and show its state only as a claim", () => {
		const out = html(
			createElement(Confirmation, {
				action: "Merge #555",
				digest: "b".repeat(64),
				executor: "track",
				expiresAt: 1_000,
				state: "approved",
				now: 0,
			}),
		);
		expect(out).toContain("Unverified");
		expect(out).toContain("Claimed state: Approved");
		expect(out).toContain('data-verified="false"');
	});

	it("show a policy warning beside a tool call's status, in words", () => {
		const out = html(
			createElement(Tool, {
				server: "web",
				tool: "fetch",
				status: "ok",
				warning: "The target policy would refuse this call (report only, not enforced)",
			}),
		);
		expect(out).toContain("Done");
		expect(out).toContain("would refuse this call");
	});
});
