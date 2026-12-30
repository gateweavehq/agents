import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";
import { AGENT, addAgent, startWorkspace, waitForAnimations, waitForHydration } from "./helpers";

test("Ctrl K finds pages, settings and agents, and goes there", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);
	await page.goto(`/${slug}`);
	await waitForHydration(page);
	const search = page.getByRole("dialog", { name: "Search" });
	const box = search.getByRole("combobox");

	await page.keyboard.press("Control+k");
	await expect(box).toBeFocused();
	await expect(search.getByRole("option", { name: "Overview" })).toBeVisible();
	await expect(search.getByText("Loading names…")).toHaveCount(0);
	await waitForAnimations(search);
	const { violations } = await new AxeBuilder({ page })
		.include('[role="dialog"]')
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
		.analyze();
	expect(violations).toEqual([]);

	await box.fill("audit");
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(new RegExp(`/${slug}/settings/audit$`));
	await expect(search).toHaveCount(0);

	await page.keyboard.press("Control+k");
	await box.fill(AGENT);
	await search.getByRole("option", { name: AGENT }).click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/agents/[^/]+$`));
	await expect(page.getByRole("heading", { name: AGENT })).toBeVisible();

	// An open form keeps its place: the keys do nothing until it is closed.
	await page.goto(`/${slug}/agents?open=agent`);
	const name = page.getByRole("dialog").getByLabel("Name");
	await name.fill("Half written");
	await page.keyboard.press("Control+k");
	await expect(search).toHaveCount(0);
	await expect(name).toHaveValue("Half written");
});

test("on a phone the search opens from the top bar, and its last entry can be pressed", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 560 });
	const { slug } = await startWorkspace(page);
	await waitForHydration(page);
	// The closed menu holds the other one, which nobody can reach.
	await page.getByRole("button", { name: "Search", exact: true }).click();
	const search = page.getByRole("dialog", { name: "Search" });
	const last = search.getByRole("option").last();
	await last.scrollIntoViewIfNeeded();
	await expect(last).toBeInViewport({ ratio: 1 });
	await last.click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/settings(/|$)`));
});
