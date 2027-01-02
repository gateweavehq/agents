import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { startWorkspace, waitForAnimations, waitForHydration } from "./helpers";

test.setTimeout(120_000);

const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
async function accessible(page: Page, state: string): Promise<void> {
	const { violations } = await new AxeBuilder({ page }).withTags(tags).analyze();
	expect(violations, `${state}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
}

async function addStep(page: Page, kind: string): Promise<void> {
	await page.getByRole("button", { name: "Add a step" }).press("Enter");
	await page.getByRole("menuitem", { name: kind }).press("Enter");
}

test("a flow is written with the keyboard, and says what is wrong beside the field", async ({
	page,
}) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/flows`);
	await waitForHydration(page);
	await expect(page.getByRole("link", { name: /Set it up/ })).toHaveCount(3);
	await accessible(page, "empty");

	await page.getByRole("link", { name: /Form answers to issues/ }).click();
	await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Form answers to issues");
	await expect(page.getByText("2 fields to fill in")).toBeVisible();
	await page.getByRole("button", { name: "Create flow" }).press("Enter");
	await expect(page.getByText("2 things need your attention.")).toBeVisible();
	const server = page.getByLabel("Gateweave Track server");
	await expect(server).toBeFocused();
	await expect(server).toHaveAccessibleDescription(/Choose a Gateweave Track server/);
	await accessible(page, "with problems");

	await page.goto(`/${slug}/flows/new`);
	await waitForHydration(page);
	await page.getByLabel("Name", { exact: true }).fill("Pause");
	await addStep(page, "Wait a while");
	// The new step is open, and its first field has the focus.
	const steps = page.getByRole("list").filter({ has: page.getByRole("button", { name: /^Move/ }) });
	await expect(steps.getByLabel("Name")).toBeFocused();
	await page.keyboard.type("First pause");
	await addStep(page, "Wait for approval");
	await page.getByLabel("What to ask", { exact: true }).fill("Go on?");
	await expect(steps.getByRole("button", { expanded: true })).toHaveText([/First/, /2\. Wait/]);

	// The focus stays with the step that moved, on a button that still works.
	await page.getByRole("button", { name: "Move up: Wait for approval" }).press("Enter");
	await expect(steps.getByRole("button", { expanded: true })).toHaveText([/1\. Wait/, /2\. First/]);
	const down = page.getByRole("button", { name: "Move down: Wait for approval" });
	await expect(down).toBeFocused();
	await down.press("Enter");
	await expect(page.getByRole("button", { name: "Move up: Wait for approval" })).toBeFocused();
	await page.getByRole("button", { name: "Remove: First pause" }).press("Enter");
	await expect(steps.getByRole("button", { expanded: true })).toHaveCount(1);
	await expect(steps.getByRole("button", { expanded: true })).toBeFocused();
});

test("a run waits for a person, shows what an answer does, and goes on with it", async ({
	page,
}) => {
	const { slug, person } = await startWorkspace(page);
	await page.goto(`/${slug}/flows/new`);
	await waitForHydration(page);
	await page.getByLabel("Name", { exact: true }).fill("Two answers");
	await addStep(page, "Wait for approval");
	await page.getByLabel("What to ask", { exact: true }).fill("Shall it pause after: {{input}}");
	await addStep(page, "Wait a while");
	await page.getByLabel("How long", { exact: true }).fill("1");
	await page.getByLabel("How long: unit").selectOption("second");
	await page.getByRole("button", { name: "Create flow" }).click();
	await expect(page.getByRole("heading", { name: "Two answers" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Start now" })).toBeDisabled();
	await page.getByRole("button", { name: "Turn on" }).click();

	for (const answer of ["Approve", "Refuse"]) {
		await page.getByRole("button", { name: "Start now" }).click();
		await page.getByLabel("What the run begins with").fill("<b>the release</b>");
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await expect(page.getByText("This run waits for your answer")).toBeVisible({ timeout: 20_000 });
		await expect(page.getByText("Shall it pause after: <b>the release</b>")).toBeVisible();
		await expect(page.getByText("1 second")).toBeVisible();
		await accessible(page, "waiting");
		await page.getByRole("button", { name: answer }).click();
		const ended = answer === "Approve" ? "Succeeded" : "Stopped";
		await expect(page.getByRole("banner").or(page.locator("header")).getByText(ended)).toBeVisible({
			timeout: 30_000,
		});
		await expect(
			page.getByText(`${answer === "Approve" ? "Approved" : "Refused"} by ${person.name}`),
		).toBeVisible();
		await page.getByRole("link", { name: "Two answers" }).click();
		await expect(page.getByRole("button", { name: "Start now" })).toBeEnabled();
	}
	await page.goto(`/${slug}/flows`);
	await expect(page.getByRole("listitem").filter({ hasText: "Two answers" })).toContainText(
		"Stopped",
	);
});

test("leaving with changes that were not saved asks first", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/flows`);
	await waitForHydration(page);
	await page.getByRole("main").getByRole("link", { name: "New flow" }).click();
	const name = page.getByLabel("Name", { exact: true });
	const back = page.locator("header").getByRole("link", { name: "Flows", exact: true });
	const question = page.getByRole("dialog", { name: "Leave without saving?" });

	// Nothing was written yet, or it was taken back: nothing to ask.
	await name.fill("Pause");
	await name.fill("");
	await back.click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/flows$`));

	await page.getByRole("main").getByRole("link", { name: "New flow" }).click();
	await name.fill("Pause");
	await back.press("Enter");
	await expect(question).toBeVisible();
	await waitForAnimations(question);
	await accessible(page, "leaving");
	await question.getByRole("button", { name: "Cancel" }).press("Enter");
	await expect(question).toBeHidden();
	await expect(name).toHaveValue("Pause");
	// The browser's own way back asks too, and so does a ready flow, which would take its place.
	await page.goBack();
	await expect(question).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(name).toHaveValue("Pause");
	await page.getByRole("link", { name: "Weekly summary" }).click();
	await expect(question).toBeVisible();
	await page.keyboard.press("Escape");
	// Closing the tab asks in the browser's words.
	let asked = "";
	page.once("dialog", async (dialog) => {
		asked = dialog.type();
		await dialog.dismiss();
	});
	await page.close({ runBeforeUnload: true });
	await expect.poll(() => asked).toBe("beforeunload");

	// Saving is not leaving, and a saved flow can be left.
	await addStep(page, "Wait a while");
	await page.getByRole("button", { name: "Create flow" }).click();
	await expect(page.getByRole("heading", { name: "Pause" })).toBeVisible();
	await page.getByRole("button", { name: "Turn on" }).click();
	const start = page.getByRole("button", { name: "Start now" });
	await expect(start).toBeEnabled();
	await name.fill("A longer pause");
	await expect(start).toBeDisabled();
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.getByRole("heading", { name: "A longer pause" })).toBeVisible();
	await expect(name).toHaveValue("A longer pause");
	await expect(start).toBeEnabled();
	await name.fill("Another");
	await back.click();
	await question.getByRole("button", { name: "Leave" }).click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/flows$`));
	await expect(page.getByRole("link", { name: /A longer pause/ })).toBeVisible();
});

test("a run is stopped, and its flow deleted with the runs still to read", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/flows/new`);
	await waitForHydration(page);
	await page.getByLabel("Name", { exact: true }).fill("Long pause");
	await addStep(page, "Wait a while");
	await page.getByRole("button", { name: "Create flow" }).click();
	await page.getByRole("button", { name: "Turn on" }).click();
	const state = page.locator("header");

	await page.getByRole("button", { name: "Start now" }).click();
	await expect(state.getByText("Waiting")).toBeVisible({ timeout: 20_000 });
	await page.getByRole("button", { name: "Stop", exact: true }).click();
	const stop = page.getByRole("dialog", { name: "Stop this run?" });
	await waitForAnimations(stop);
	await accessible(page, "stopping");
	await stop.getByRole("button", { name: "Stop the run" }).click();
	await expect(state.getByText("Stopped")).toBeVisible();
	await expect(page.getByText("The run was stopped here")).toBeVisible();
	await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);

	await page.getByRole("link", { name: "Long pause" }).click();
	await page.getByRole("button", { name: "Start now" }).click();
	await expect(state.getByText("Waiting")).toBeVisible({ timeout: 20_000 });
	await page.getByRole("link", { name: "Long pause" }).click();
	await page.getByRole("button", { name: "Delete", exact: true }).click();
	await page.getByRole("button", { name: "Delete flow" }).click();
	const inTheWay = page.getByRole("dialog", { name: "A run has not ended" });
	await expect(inTheWay).toBeVisible();
	// The pointer still lies where the first question had its button.
	await page.mouse.move(0, 0);
	await waitForAnimations(inTheWay);
	await accessible(page, "a run in the way");
	// Changes that were not saved are no reason to keep a flow that is gone.
	await inTheWay.getByRole("button", { name: "Cancel" }).click();
	await page.getByLabel("Name", { exact: true }).fill("Changed");
	await page.getByRole("button", { name: "Delete", exact: true }).click();
	await page.getByRole("button", { name: "Delete flow" }).click();
	await inTheWay.getByRole("button", { name: "Stop and delete" }).click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/flows$`));
	await expect(page.getByText("Begin with a ready flow")).toBeVisible();

	await page.getByText("Runs of deleted flows").click();
	await page.getByRole("link", { name: /Long pause/ }).click();
	await expect(page.getByText("Nothing starts it any more")).toBeVisible();
	await accessible(page, "deleted");
	await expect(page.getByRole("link", { name: /Started by/ })).toHaveCount(2);
	await page
		.getByRole("link", { name: /Started by/ })
		.first()
		.click();
	await expect(page.getByRole("heading", { name: "Long pause" })).toBeVisible();
	await expect(state.getByText("Stopped")).toBeVisible();
});
