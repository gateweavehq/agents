import { expect, test } from "./fixtures";
import { addAgent, messages, openChat, startWorkspace } from "./helpers";

test("copies an agent reply as raw Markdown and shows that it worked", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const { slug } = await startWorkspace(page);
	await addAgent(page, slug);

	const reply = "# Plan\n\n- Run `pnpm verify`\n- Check **CI**\n\n```sh\npnpm test\n```";
	await page.route("**/get-messages", async (route) => {
		await route.fulfill({
			contentType: "application/json",
			body: JSON.stringify([
				{
					id: "u1",
					role: "user",
					parts: [{ type: "text", text: "Summarize the plan" }],
				},
				{
					id: "a1",
					role: "assistant",
					parts: [{ type: "text", text: reply }],
				},
			]),
		});
	});

	await openChat(page, slug);

	const list = messages(page);
	const copyReply = list.getByRole("button", { name: "Copy reply" });
	await expect(copyReply).toHaveCount(1);
	await copyReply.click();
	await expect(list.getByRole("button", { name: "Copied" })).toBeVisible();
	await expect
		.poll(async () =>
			(await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n"),
		)
		.toBe(reply);
});
