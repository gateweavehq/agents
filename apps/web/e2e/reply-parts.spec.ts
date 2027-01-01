import { expect, test } from "./fixtures";
import { AGENT, addAgent, messages, openChat, startWorkspace, waitForHydration } from "./helpers";

const fence = "```";
const part = (component: string, props: unknown) =>
	`${fence}gateweave-ui\n${JSON.stringify({ component, props })}\n${fence}`;
const TABLE = part("Table", {
	title: "Failed runs",
	columns: ["Run", "Repository", "Branch", "Reason", "Started", "Took"],
	rows: [["#41", "gateweave/agents", "feat/a-long-branch-name", "Tests failed", "Monday", "4 min"]],
});
const BARS = part("Bars", {
	title: "Runs per day",
	bars: [
		{ label: "Monday, the day after the release", value: 1200000 },
		{ label: "Tuesday", value: 3 },
	],
});

test("a table and bars fit a phone and a desktop", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);
	await page.route("**/get-messages", (route) =>
		route.fulfill({
			contentType: "application/json",
			body: JSON.stringify([
				{ id: "u1", role: "user", parts: [{ type: "text", text: "How did it go?" }] },
				{ id: "a1", role: "assistant", parts: [{ type: "text", text: `${TABLE}\n\n${BARS}` }] },
			]),
		}),
	);
	await openChat(page, slug);
	const list = messages(page);
	const box = list.getByRole("region", { name: "Failed runs" });

	for (const width of [390, 768, 1440]) {
		await page.setViewportSize({ width, height: 800 });
		await expect(box.getByRole("columnheader", { name: "Reason" })).toBeAttached();
		await expect(list.getByText("1,200,000")).toBeVisible();
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		);
		expect(overflow, `the page at ${width} px`).toBe(0);
		const sizes = await box.evaluate((el) => [el.scrollWidth, el.clientWidth]);
		if (width === 390) expect(sizes[0]).toBeGreaterThan(sizes[1] ?? 0);
		for (const colorScheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme });
			const path = process.env.SHOTS && `${process.env.SHOTS}/parts-${width}-${colorScheme}.png`;
			if (path) await page.screenshot({ path });
		}
	}
});

test("a part that is still arriving waits as a placeholder", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);
	// The server has no model to answer with, so its reply is played here, over the page's socket.
	let reply: ((chunk: object | null) => void) | undefined;
	await page.routeWebSocket(/\/api\/chat\//, (socket) => {
		const server = socket.connectToServer();
		socket.onMessage((message) => {
			const frame = JSON.parse(String(message));
			if (frame.type !== "cf_agent_use_chat_request") return server.send(message);
			reply = (chunk) =>
				socket.send(
					JSON.stringify({
						type: "cf_agent_use_chat_response",
						id: frame.id,
						body: chunk ? JSON.stringify(chunk) : "",
						done: chunk === null,
					}),
				);
		});
	});
	await openChat(page, slug);
	await waitForHydration(page);
	await page.getByLabel(`Message ${AGENT}`).fill("How did it go?");
	await page.getByRole("button", { name: "Send" }).click();
	await expect.poll(() => Boolean(reply)).toBe(true);

	const list = messages(page);
	const coming = list.getByText("Preparing a part…");
	reply?.({ type: "start", messageId: "a1" });
	reply?.({ type: "text-start", id: "t" });
	reply?.({ type: "text-delta", id: "t", delta: BARS.slice(0, 60) });
	await expect(coming).toBeVisible();
	await expect(list.locator("pre")).toHaveCount(0);
	reply?.({ type: "text-delta", id: "t", delta: `${BARS.slice(60)}\n\n${TABLE.slice(0, 60)}` });
	await expect(list.getByText("1,200,000")).toBeVisible();
	await expect(coming).toBeVisible();

	// The reply ends with the second block unfinished: it is the code it is.
	reply?.({ type: "text-end", id: "t" });
	reply?.({ type: "finish" });
	reply?.(null);
	await expect(coming).toBeHidden();
	await expect(list.locator("pre")).toContainText('"component":"Table"');
});
