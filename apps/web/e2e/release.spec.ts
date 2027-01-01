import { expect, test } from "./fixtures";
import { createWorkspace, signUp, waitForHydration } from "./helpers";

// A page that was open when the server was released again. The release is stood in for at the
// network: a script file of the old build is gone, or a call names a function the server lacks.

test("a page whose script file is gone loads itself once, then offers a reload", async ({
	page,
}) => {
	await signUp(page);
	const { slug } = await createWorkspace(page);
	await page.goto(`/${slug}`);
	await waitForHydration(page);

	let loads = 0;
	page.on("load", () => loads++);
	// The files of the page not opened yet are gone, as their old names are after a release.
	const gone = /\/assets\/library[^/]*\.js$/;
	await page.route(gone, (route) => route.fulfill({ status: 404, body: "" }));
	await page.getByRole("link", { name: "Library", exact: true }).first().click();

	// The button can be seen for a moment before the page loads itself: count once that has ended.
	let seen = -1;
	const settled = () => {
		const same = loads > 0 && loads === seen;
		seen = loads;
		return same;
	};
	await expect.poll(settled, { intervals: [1500], timeout: 15_000 }).toBe(true);
	await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
	// The router loads the page once by itself, and the error page once more for this build.
	expect(loads).toBeLessThanOrEqual(3);

	await page.unroute(gone);
	await page.getByRole("button", { name: "Reload" }).click();
	await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
});

test("a save of a function the server no longer has says so, and the editor keeps its text", async ({
	page,
}) => {
	await signUp(page);
	const { slug } = await createWorkspace(page);
	await page.goto(`/${slug}/agents`);
	await waitForHydration(page);
	await page.getByRole("button", { name: "New agent" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Name").fill("Release check");
	await dialog.getByLabel("Description").fill("Text that must not be lost");
	await dialog.getByLabel("Model", { exact: true }).fill("@cf/meta/llama-3.1-8b-instruct");

	// The server really is asked, for a function it does not have.
	await page.route("**/_serverFn/*", (route) =>
		route.request().method() === "POST"
			? route.continue({
					url: route
						.request()
						.url()
						.replace(/_serverFn\/[^/?]+/, "_serverFn/0"),
				})
			: route.continue(),
	);
	await dialog.getByRole("button", { name: /create/i }).click();
	await expect(dialog.getByText("Agents was updated.", { exact: false })).toBeVisible();

	await page.unroute("**/_serverFn/*");
	await page.reload();
	await waitForHydration(page);
	await page.getByRole("button", { name: "New agent" }).click();
	await expect(dialog.getByLabel("Description")).toHaveValue("Text that must not be lost");
});
