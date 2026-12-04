import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { startWorkspace, waitForHydration } from "./helpers";

// What a person or a screen reader meets on the way in and inside a workspace: the sign-in page,
// the workspace list and a workspace's pages. Each scan asserts the exact surface it means first,
// so a redirect, an error or a loading shell can never pass for it. The bar these tests hold is
// zero automated axe violations on the tested states with the WCAG A and AA rule tags below; it is
// not a blanket WCAG conformance claim, which automated scanning cannot make. Flows are covered by
// the other specs.

const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test.setTimeout(180_000);

async function accessible(page: Page, state: string): Promise<void> {
	const result = await new AxeBuilder({ page }).withTags(tags).analyze();
	expect(result.violations, `${state}: ${JSON.stringify(result.violations, null, 2)}`).toEqual([]);
}

test("the sign-in and sign-up states scan clean", async ({ page }) => {
	await page.goto("/login", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await expect(page).toHaveURL(/\/login$/);
	await expect(page.getByLabel("Email")).toBeVisible();
	await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
	await accessible(page, "sign-in");
	await page.goto("/login?mode=sign-up", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await expect(page).toHaveURL(/\/login\?mode=sign-up/);
	await expect(page.getByLabel("Name")).toBeVisible();
	await expect(page.getByRole("button", { name: "Create account" })).toBeVisible();
	await accessible(page, "sign-up");
});

test("the workspace list scans clean", async ({ page }) => {
	await startWorkspace(page);
	await page.goto("/", { waitUntil: "networkidle" });
	await waitForHydration(page);
	await expect(page.getByRole("heading", { name: "Workspaces" })).toBeVisible();
	await accessible(page, "workspace list");
});

test("a workspace's start page scans clean", async ({ page }) => {
	const { slug, name } = await startWorkspace(page);
	await page.goto(`/${slug}`, { waitUntil: "networkidle" });
	await waitForHydration(page);
	// The workspace's own unique name: nothing a redirect or a shell renders can carry it.
	await expect(page).toHaveURL(new RegExp(`/${slug}$`));
	await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
	await accessible(page, "workspace start");
});

test("an empty workspace's agents and chat pages scan clean", async ({ page }) => {
	const { slug, name } = await startWorkspace(page);
	for (const [surface, path] of [
		["agents", "agents"],
		["chat", "chat"],
	] as const) {
		await page.goto(`/${slug}/${path}`, { waitUntil: "load" });
		await waitForHydration(page);
		await expect(page).toHaveURL(new RegExp(`/${slug}/${path}$`));
		await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
		await accessible(page, `workspace ${surface}`);
	}
});
