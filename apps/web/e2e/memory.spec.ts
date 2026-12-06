import { expect, test } from "./fixtures";
import { startWorkspace, waitForHydration } from "./helpers";

test("an admin adds a memory replacement and reads its chain", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const firstText = "The release branch is main.";
	const secondText = "The release branch is stable.";

	await page.goto(`/${slug}/memory`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "New memory" }).click();
	let dialog = page.getByRole("dialog");
	await dialog.getByLabel("Text").fill(firstText);
	await dialog.getByLabel("Topic key").fill("Release-Branch");
	await dialog.getByRole("button", { name: "Add memory" }).click();
	await expect(dialog).toBeHidden();
	const first = page
		.getByRole("listitem")
		.filter({ has: page.getByText(firstText, { exact: true }) });
	await expect(first).toContainText("Topic release-branch");

	await page.getByRole("button", { name: "New memory" }).click();
	dialog = page.getByRole("dialog");
	await dialog.getByLabel("Text").fill(secondText);
	await dialog.getByLabel("Replaces").selectOption({ label: firstText });
	await dialog.getByRole("button", { name: "Add memory" }).click();
	await expect(dialog).toBeHidden();

	const replacement = page
		.getByRole("listitem")
		.filter({ has: page.getByText(secondText, { exact: true }) });
	await expect(replacement).toContainText("Topic release-branch");
	await expect(replacement).toContainText(`Replaces “${firstText}”`);
	await expect(first).toContainText(`Replaced by “${secondText}”`);

	await replacement.getByRole("link", { name: `“${firstText}”` }).click();
	await expect(page).toHaveURL(/#memory-/);
	await expect(first).toBeVisible();
});
