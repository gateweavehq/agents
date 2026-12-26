import { expect, test } from "./fixtures";
import {
	AGENT,
	addAgent,
	messages,
	openChat,
	startWorkspace,
	waitForHydration,
	waitForTurnEnd,
} from "./helpers";

// The menu, the conversations and the open conversation share the width from 1024 px on. Below
// that, the conversations and the open one take turns.

test("an open conversation has room for its words on every screen", async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);
	await openChat(page, slug);
	const conversations = page.getByRole("complementary", { name: "Conversations" });
	const back = page.getByRole("link", { name: "All conversations" });

	for (const [width, least, beside] of [
		[1440, 700, true],
		[1024, 400, true],
		[1023, 600, false],
		[768, 400, false],
		[390, 320, false],
	] as const) {
		await page.setViewportSize({ width, height: 800 });
		await expect(conversations).toBeVisible({ visible: beside });
		await expect(back).toBeVisible({ visible: !beside });
		const box = await page.getByLabel(`Message ${AGENT}`).boundingBox();
		expect(box?.width, `the message box at ${width} px`).toBeGreaterThan(least);
	}

	await back.click();
	await expect(conversations.getByRole("link", { name: /New conversation/ })).toBeVisible();
});

test("a phone starts a conversation, also from below a long list", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);
	await page.setViewportSize({ width: 390, height: 400 });
	for (let started = 0; started < 6; started++) await openChat(page, slug);

	await page.goto(`/${slug}/chat`);
	await waitForHydration(page);
	const start = page.getByRole("heading", { name: "Start a conversation" });
	await expect(start).not.toBeInViewport();
	await page.getByRole("link", { name: "New", exact: true }).click();
	await expect(start).toBeInViewport();

	// Again, with the address already the same.
	await page.getByRole("link", { name: "New", exact: true }).scrollIntoViewIfNeeded();
	await expect(start).not.toBeInViewport();
	await page.getByRole("link", { name: "New", exact: true }).click();
	await expect(start).toBeInViewport();
});

test.describe("in a browser far from the server, in another language", () => {
	test.use({ locale: "de-DE", timezoneId: "Asia/Bangkok" });

	// Each page is loaded from the server; the fixture fails the test when React renders one again.
	test("the pages of a chat and its run keep the server's page and show the reader's time", async ({
		page,
	}) => {
		const { slug } = await startWorkspace(page);
		await addAgent(page, slug);
		const box = await openChat(page, slug);
		await box.fill("What changed?");
		await page.getByRole("button", { name: "Send" }).click();
		await expect(messages(page).getByText("What changed?")).toBeVisible();
		await waitForTurnEnd(page);
		// As when a minute passes between the server's page and the browser's first render of it.
		await page.clock.setSystemTime(Date.now() + 5 * 60_000);
		await page.reload();
		await waitForHydration(page);
		await expect(messages(page).getByText("What changed?")).toBeVisible();

		await page.goto(`/${slug}/runs`);
		await waitForHydration(page);
		await page
			.getByRole("link", { name: new RegExp(AGENT) })
			.first()
			.click();
		await expect(page).toHaveURL(/\/runs\/.+/);
		await page.reload();
		await waitForHydration(page);
		const started = page.getByText(/^Started by /);
		// The run's own time, not the clock's: by now that can be on the next day.
		const at = await started.locator("time").first().getAttribute("datetime");
		const local = new Intl.DateTimeFormat("en-US", {
			dateStyle: "medium",
			timeStyle: "short",
			timeZone: "Asia/Bangkok",
		}).format(new Date(at ?? ""));
		await expect(started).toContainText(local);
		await expect(started).not.toContainText("UTC");
	});
});
