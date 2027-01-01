import { expect, test } from "./fixtures";
import { startWorkspace, waitForHydration } from "./helpers";

test("on a phone the menu works with the keyboard, and gives the focus back", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 700 });
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	const menu = page.getByRole("complementary");
	const open = page.getByRole("button", { name: "Open menu", includeHidden: true });
	await expect(menu).toHaveCount(0);
	await expect(open).toHaveAttribute("aria-expanded", "false");

	await open.focus();
	await page.keyboard.press("Enter");
	await expect(open).toHaveAttribute("aria-expanded", "true");
	await expect(menu.getByRole("button").first()).toBeFocused();
	// The page behind is out of reach.
	await expect(page.locator("[inert] main")).toHaveCount(1);

	// Escape closes the workspace's own menu first, and then this one.
	await page.keyboard.press("Enter");
	await expect(page.getByRole("menuitem").first()).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("menuitem")).toHaveCount(0);
	await expect(menu).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	await expect(open).toBeFocused();

	// The search opened from it gives the focus back to the button in sight.
	await page.keyboard.press("Enter");
	await menu.getByRole("button", { name: /^Search/ }).click();
	await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(open).toBeFocused();
});

test("after a row is removed the focus goes to its section's heading", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/models`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "Add key: Anthropic" }).focus();
	await page.keyboard.press("Enter");
	await expect(page.getByLabel("Key", { exact: true })).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("button", { name: "Add key: Anthropic" })).toBeFocused();

	await page.keyboard.press("Enter");
	await page.getByLabel("Key", { exact: true }).fill("key-one-made-up-for-this-test");
	await page.keyboard.press("Enter");
	const remove = page.getByRole("button", { name: "Remove: Anthropic" });
	await remove.focus();
	await page.keyboard.press("Enter");
	await page.getByRole("dialog").getByRole("button", { name: "Remove" }).press("Enter");
	await expect(remove).toHaveCount(0);
	await expect(page.locator(":focus")).toHaveRole("heading");
});

test("a dialog opened from a menu gives the focus back to the menu's button", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/agents`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "New agent" }).first().click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Name").fill("Menu agent");
	await dialog.getByLabel("Provider").selectOption("anthropic");
	await dialog.getByLabel("Model", { exact: true }).fill("claude-sonnet-5-5");
	await dialog.getByRole("button", { name: "Create agent" }).click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/agents/[^/]+`));
	await page.getByRole("button", { name: "New trigger" }).click();
	await dialog.getByLabel("Name").fill("Assigned issues");
	await dialog.getByLabel("Prompt").fill("Say what happened.");
	await dialog.getByRole("button", { name: "Create trigger" }).click();
	await page.getByRole("button", { name: "Done" }).click();
	await expect(dialog).toHaveCount(0);

	const actions = page.getByRole("button", { name: "Trigger actions: Assigned issues" });
	await actions.focus();
	await page.keyboard.press("Enter");
	await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
	await expect(dialog).toBeVisible();
	// The menu is still closing for a moment, and gives the focus to its button as it goes.
	await expect(page.getByRole("menu")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(actions).toBeFocused();

	await page.keyboard.press("Enter");
	await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
	await dialog.getByRole("button", { name: /^Delete/ }).press("Enter");
	await expect(actions).toHaveCount(0);
	await expect(dialog).toHaveCount(0);
	await expect(page.locator(":focus")).toHaveRole("heading");
});
