import { expect, newBrowserContext, test } from "./fixtures";
import {
	AGENT,
	addAgent,
	messages,
	newPerson,
	openChat,
	signUp,
	startWorkspace,
	waitForHydration,
} from "./helpers";

// What every page's policy could break without any other suite noticing: `nothingRefused` in
// fixtures.ts fails any of these if a page was refused something.

test("someone starts a workspace, adds an agent and talks to it", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);

	const box = await openChat(page, slug);
	const words = "These words go over the socket";
	await box.fill(words);
	await page.getByRole("button", { name: "Send" }).click();
	await expect(messages(page).getByText(words)).toBeVisible();
	// However the made-up key's turn ended, it ended, and the box takes words again.
	await expect(page.getByRole("button", { name: "Send" })).toBeVisible({ timeout: 30_000 });

	await page.reload();
	await expect(messages(page).getByText(words)).toBeVisible();
});

test("the other pages of a workspace load", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const pages: [string, string][] = [
		["agents", "Agents"],
		["teams", "Teams"],
		["chat", "Chat"],
		["settings/models", "Workers AI"],
		["settings/members", "Members"],
		["settings/audit", "Audit log"],
	];
	for (const [path, heading] of pages) {
		await page.goto(`/${slug}/${path}`);
		await waitForHydration(page);
		await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
	}
});

test("an admin's changes reach the audit log", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);

	await page.goto(`/${slug}/settings/audit`);
	await waitForHydration(page);
	const log = page.getByRole("list", { name: "Audit log" });
	await expect(log.getByText("saved the Anthropic key")).toBeVisible();
	await expect(log.getByText(`created the agent ${AGENT}`)).toBeVisible();
});

test("someone joins by an invitation", async ({ page, browser }) => {
	const { name, slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	const guest = newPerson("guest");
	await page.getByLabel("Email address").fill(guest.email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const invitation = await page.getByLabel("Invite link").first().inputValue();
	expect(invitation).toContain("/invite#");

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await guestPage.goto(invitation);
		await waitForHydration(guestPage);
		await guestPage.getByRole("link", { name: "Create an account" }).click();
		await waitForHydration(guestPage);
		await guestPage.getByLabel("Name").fill(guest.name);
		await guestPage.getByLabel("Password").fill(guest.password);
		await guestPage.getByRole("button", { name: "Create account" }).click();
		const join = guestPage.getByRole("button", { name: `Join ${name}` });
		await expect(join).toBeEnabled();
		await join.click();
		await expect(guestPage).toHaveURL(new RegExp(`/${slug}(/|$)`));
		expect(
			await guestPage.evaluate(() => localStorage.getItem("gateweave.agents.pendingInvitation")),
		).toBeNull();
	} finally {
		await guestContext.close();
	}
});

test("a changed invitation fragment replaces the invitation on the page", async ({
	page,
	browser,
}) => {
	const { name, slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const invitation = await page.getByLabel("Invite link").first().inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await guestPage.goto(invitation);
		await waitForHydration(guestPage);
		await expect(guestPage.getByRole("heading", { name: `Join ${name}` })).toBeVisible();

		await guestPage.evaluate(() => {
			window.location.hash = "missing-invitation";
		});
		await expect(
			guestPage.getByRole("heading", { name: "This invitation is no longer valid" }),
		).toBeVisible();
		await expect(guestPage.getByRole("heading", { name: `Join ${name}` })).toHaveCount(0);
	} finally {
		await guestContext.close();
	}
});

test("an invitee can retry joining after a network failure", async ({ page, browser }) => {
	const { name, slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	const guest = newPerson("guest");
	await page.getByLabel("Email address").fill(guest.email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const invitation = await page.getByLabel("Invite link").first().inputValue();
	expect(invitation).toContain("/invite#");
	const invitationId = decodeURIComponent(new URL(invitation).hash.slice(1));

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		const requestUrls: string[] = [];
		guestPage.on("request", (request) => requestUrls.push(request.url()));
		await signUp(guestPage, guest);
		await guestPage.goto(invitation);
		await waitForHydration(guestPage);
		const join = guestPage.getByRole("button", { name: `Join ${name}` });
		const decline = guestPage.getByRole("button", { name: "Decline" });
		await expect(join).toBeEnabled();
		expect(new URL(guestPage.url()).hash).toBe("");
		expect(requestUrls.some((url) => url.includes(invitationId))).toBe(false);
		await guestContext.setOffline(true);
		await join.click();
		await expect(guestPage.getByText("Could not join")).toBeVisible();
		await expect(guestPage.getByText("Check your connection and try again.")).toBeVisible();
		await expect(join).toBeEnabled();
		await expect(decline).toBeEnabled();
		await guestContext.setOffline(false);
		await join.click();
		await expect(guestPage).toHaveURL(new RegExp(`/${slug}(/|$)`));
		expect(
			await guestPage.evaluate(() => localStorage.getItem("gateweave.agents.pendingInvitation")),
		).toBeNull();
	} finally {
		await guestContext.setOffline(false);
		await guestContext.close();
	}
});

test("an invitation cannot be answered before its page's script has run", async ({
	page,
	browser,
}) => {
	const { name, slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/members`);
	await waitForHydration(page);
	const guest = newPerson("guest");
	await page.getByLabel("Email address").fill(guest.email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const invitation = await page.getByLabel("Invite link").first().inputValue();

	const guestContext = await newBrowserContext(browser);
	let release = () => {};
	try {
		const guestPage = await guestContext.newPage();
		await signUp(guestPage, guest);
		// A slow connection: the page is there to read and press well before its script is. Pressed
		// then, a button that looked ready did nothing, and the guest stayed on the invitation.
		const arrived = new Promise<void>((resolve) => {
			release = resolve;
		});
		await guestPage.route(/\/assets\/[^/]+\.js$/, async (route) => {
			await arrived;
			await route.continue();
		});
		// Links made before the fragment form still open their invitation until they expire.
		const invitationId = decodeURIComponent(new URL(invitation).hash.slice(1));
		const legacyLink = new URL(`/invite/${encodeURIComponent(invitationId)}`, invitation).href;
		await guestPage.goto(legacyLink, { waitUntil: "commit" });
		const join = guestPage.getByRole("button", { name: `Join ${name}` });
		await expect(join).toBeDisabled();
		await expect(guestPage.getByRole("button", { name: "Decline" })).toBeDisabled();

		release();
		await join.click();
		await expect(guestPage).toHaveURL(new RegExp(`/${slug}(/|$)`));
	} finally {
		release();
		await guestContext.close();
	}
});

test("the pull request review card is offered now that the replay gate has passed", async ({
	page,
}) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/agents`);
	await waitForHydration(page);
	await expect(page.getByText("Triage Track issues", { exact: true })).toBeVisible();
	await expect(page.getByText("Review pull requests", { exact: true })).toBeVisible();
});

test("someone adds a ready-made setup that asks for its server's address", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/setups`);
	await waitForHydration(page);
	await page
		.locator("li")
		.filter({ has: page.getByText("Gateweave Mail", { exact: true }) })
		.getByRole("button", { name: "Add to workspace" })
		.click();

	const dialog = page.getByRole("dialog");
	const address = dialog.getByLabel("Your Mail's MCP address");
	await expect(address).toHaveAttribute("placeholder", "https://mail.example.com/mcp");
	await address.fill("http://mail.acme.dev/mcp");
	await dialog.getByRole("button", { name: "Add to workspace" }).click();
	await expect(dialog.getByRole("alert")).toContainText("The URL must start with https://");

	await address.fill("https://mail.acme.dev/mcp");
	await dialog.getByRole("button", { name: "Add to workspace" }).click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/setups/[^/]+$`));
	// The preview writes the address given, and the key only as the variable that holds it.
	const preview = page.locator("pre").filter({ hasText: '"gateweave-mail"' }).first();
	await expect(preview).toContainText('"url": "https://mail.acme.dev/mcp"');
	await expect(preview).toContainText("GATEWEAVE_MAIL_KEY");
	await expect(page.getByText("https://mail.example.com/mcp")).toHaveCount(0);
});

test("a bare invitation page asks for the link again instead of calling it dead", async ({
	browser,
}) => {
	const context = await newBrowserContext(browser);
	try {
		const page = await context.newPage();
		await signUp(page);
		await page.goto("/invite");
		await waitForHydration(page);
		await expect(
			page.getByRole("heading", { name: "Open your invitation link again" }),
		).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "This invitation is no longer valid" }),
		).toHaveCount(0);
	} finally {
		await context.close();
	}
});

test("a failed invitation preview retries with the id kept in memory", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	await page.goto(`/${workspace.slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").first().inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		await guestContext.addInitScript(() => {
			const getItem = Storage.prototype.getItem;
			const setItem = Storage.prototype.setItem;
			const removeItem = Storage.prototype.removeItem;
			Object.defineProperty(Storage.prototype, "getItem", {
				value(key: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					return getItem.call(this, key);
				},
			});
			Object.defineProperty(Storage.prototype, "setItem", {
				value(key: string, value: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					setItem.call(this, key, value);
				},
			});
			Object.defineProperty(Storage.prototype, "removeItem", {
				value(key: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					removeItem.call(this, key);
				},
			});
		});
		let abortedPreview = false;
		await guestContext.route("**/*", async (route) => {
			const request = route.request();
			if (!abortedPreview && request.method() === "POST") {
				abortedPreview = true;
				await route.abort();
				return;
			}
			await route.continue();
		});
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await waitForHydration(guestPage);
		await expect(
			guestPage.getByRole("heading", { name: "The invitation could not be opened" }),
		).toBeVisible();

		await guestPage.getByRole("button", { name: "Try again" }).click();
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		await expect(guestPage.getByText("could not keep the invitation")).toBeVisible();
	} finally {
		await guestContext.close();
	}
});
