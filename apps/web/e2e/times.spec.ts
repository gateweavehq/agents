import { expect, test } from "./fixtures";
import { addAgent, newPerson, startWorkspace, waitForHydration } from "./helpers";

test.use({
	locale: "de-DE",
	// Where it is another day than in UTC, which is what the server writes.
	timezoneId: new Date().getUTCHours() < 12 ? "Etc/GMT+12" : "Pacific/Kiritimati",
});

// Each page is loaded from the server; the fixture fails the test when React renders one again.
test("pages keep the server's page and show the reader's times", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);

	await page.goto(`/${slug}/memory`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "New memory" }).first().click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Text").fill("Releases go out on Tuesdays.");
	await dialog.getByLabel("Recalled until").fill(`${new Date().getUTCFullYear() + 1}-06-15`);
	await dialog.locator('button[type="submit"]').click();
	await expect(dialog).toBeHidden();

	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const invitation = await page.getByLabel("Invite link").first().inputValue();

	// As when minutes pass between the server's page and the browser's first render of it.
	await page.clock.setSystemTime(Date.now() + 5 * 60_000);
	const pages: [path: string, times: number][] = [
		// Added and last checked, or only added when the check could not run.
		["settings/models", 1],
		// The invitation's end and the day its admin joined.
		["settings/members", 2],
		["settings/audit", 2],
		// Written, and the last day it is recalled.
		["memory", 2],
	];
	for (const [path, least] of pages) {
		await page.goto(`/${slug}/${path}`);
		await waitForHydration(page);
		const times = page.getByRole("main").locator("time[title]");
		await expect(times.first(), path).not.toHaveAttribute("title", /UTC/);
		const titles = await times.evaluateAll((all) => all.map((time) => time.getAttribute("title")));
		expect(titles.length, path).toBeGreaterThanOrEqual(least);
		expect(titles.join("\n"), path).not.toContain("UTC");
	}
	await expect(page.getByText("5 minutes ago").first()).toBeVisible();

	await page.goto(invitation);
	await waitForHydration(page);
	await expect(page.getByText(/The invitation expires in /)).toBeVisible();
});
