import type { ModelKeyCapPassed, SandboxMinutesPassed } from "@gateweave/agents-model";
import type { Email } from "./mailer";

/** An email before it is addressed. */
export type Message = Omit<Email, "to">;

const PRODUCT = "Gateweave Agents";
const DAY = 24 * 60 * 60 * 1000;

export function passwordResetEmail({ url }: { url: string }): Message {
	return compose({
		subject: `Reset your ${PRODUCT} password`,
		heading: "Reset your password",
		body: [
			`Someone asked to reset the password of your ${PRODUCT} account. If it was you, choose a new password below. The link works for one hour, once.`,
			"Resetting it signs you out on every device.",
		],
		action: { label: "Choose a new password", url },
		footer: "If you did not ask for this, ignore this email. Your password stays as it is.",
	});
}

export function verificationEmail({ url }: { url: string }): Message {
	return compose({
		subject: `Verify your email for ${PRODUCT}`,
		heading: "Verify your email",
		body: [
			`Confirm that this address is yours to finish setting up your ${PRODUCT} account. Workspaces you are invited to need it before you can join. The link opens a page with a button that confirms it, and works for 24 hours.`,
		],
		action: { label: "Verify email", url },
		footer: `If you did not create a ${PRODUCT} account, do not confirm it. You can ignore this email.`,
	});
}

export function invitationEmail({
	inviter,
	workspace,
	url,
	expiresAt,
	now = Date.now(),
}: {
	inviter: { name: string; email: string };
	workspace: string;
	url: string;
	expiresAt: number;
	now?: number;
}): Message {
	// Names are typed by whoever sends the invitation, so they are kept short and on one line.
	const name = clip(inviter.name, 60);
	const space = clip(workspace, 60);
	const days = Math.max(1, Math.round((expiresAt - now) / DAY));
	return composeReachable("To report an invitation you did not expect", {
		subject: `${name} invited you to ${space} on ${PRODUCT}`,
		heading: `Join ${space}`,
		body: [
			`${name} (${inviter.email}) invited you to the ${space} workspace on ${PRODUCT}, where your team keeps track of its AI agents.`,
		],
		action: { label: `Join ${space}`, url },
		footer: `The invitation works only for this email address and expires in ${days} ${days === 1 ? "day" : "days"}. If you were not expecting it, ignore this email.`,
	});
}

/** To whoever changed their password, so that someone who did not hears of it. */
export function passwordChangedEmail({ email }: { email: string }): Message {
	return composeReachable("To reach whoever runs this server", {
		notice: true,
		subject: `Your ${PRODUCT} password was changed`,
		heading: "Your password was changed",
		body: [
			`The password of the ${PRODUCT} account for ${email} was changed, from a session signed in to it. Every other session of this account is signed out.`,
		],
		footer:
			"If this was not you, reset your password from the sign-in page, which signs everyone else out, and tell whoever runs this server.",
	});
}

/** To someone whose tries at their password ran out, which may not have been them. */
export function passwordTriesSpentEmail({ email }: { email: string }): Message {
	return composeReachable("To reach whoever runs this server", {
		notice: true,
		subject: `Too many tries at your ${PRODUCT} password`,
		heading: "Too many tries at your password",
		body: [
			`Someone signed in to the ${PRODUCT} account for ${email} has tried a password too many times lately. For now a password offered from a signed-in session is refused, even if it is the right one, so it can't be changed in account settings. Signing in still works, and this comes back by itself, a little at a time.`,
		],
		footer:
			'If this was not you, someone may have a copy of a session. Choose "Sign out everywhere" in your account settings, which asks for no password. If you have a password, reset it from the sign-in page. Then tell whoever runs this server.',
	});
}

/** To whoever deleted their account, so that someone who did not hears of it. */
export function accountDeletedEmail({ email }: { email: string }): Message {
	return composeReachable("To reach whoever runs this server", {
		notice: true,
		subject: `Your ${PRODUCT} account was deleted`,
		heading: "Your account was deleted",
		body: [
			`The ${PRODUCT} account for ${email} has been deleted, from a session signed in to it. It cannot be brought back.`,
			"Your conversations with agents are being deleted. What you set up for a workspace stays with it, including tokens you connected, so revoke those at the service if you want them to stop working.",
		],
		footer:
			"If this was not you, someone else had your password or a recent session. Tell whoever runs this server.",
	});
}

/** To whoever runs the server, when its sandboxes have spent a share of the month's budget. */
export function sandboxBudgetEmail({
	share,
	spent,
	budget,
	month,
	server,
}: {
	share: number;
	spent: number;
	budget: number;
	month: string;
	server: string;
}): Message {
	const used = `$${spent.toFixed(2)} of its $${budget} budget for ${month}`;
	// Stopped before all of it is spent: what is left is less than one turn holds.
	const short = share >= 100 && spent < budget;
	return compose({
		notice: true,
		subject: short
			? `Sandboxes stopped on ${server}: too little is left of the budget for ${month}`
			: share >= 100
				? `Sandboxes stopped on ${server}: the budget for ${month} is spent`
				: `Sandboxes on ${server} have used ${share}% of the budget for ${month}`,
		heading: share >= 100 ? "Sandboxes stopped" : `${share}% of the sandbox budget used`,
		body: [
			short
				? `Sandboxes on ${server} have spent ${used}. Less is left than one turn holds, so agents that need a sandbox cannot answer until the month ends (UTC).`
				: share >= 100
					? `Sandboxes on ${server} have spent ${used}, so agents that need one cannot answer until the month ends (UTC).`
					: `Sandboxes on ${server} have spent ${used}. They stop when all of it is spent, until the month ends (UTC).`,
			`${PRODUCT} prices sandbox time at the most its machine costs, so Cloudflare's bill is lower. Raise SANDBOX_MONTHLY_BUDGET to give them more.`,
		],
		action: {
			label: "See containers in Cloudflare",
			url: "https://dash.cloudflare.com/?to=/:account/workers/containers",
		},
		footer: "You get this email because this address is the server's SANDBOX_ALERT_EMAIL.",
	});
}

/** To workspace owners and admins when model-key use reaches a share of one spending cap. */
export function modelKeyCapEmail({
	kind,
	period,
	share,
	spent,
	cap,
	resetsOn,
	workspace,
	server,
	now = Date.now(),
}: ModelKeyCapPassed & { workspace: string; server: string; now?: number }): Message {
	// Told after its period ended, by a run that crossed into the next one.
	const past = now >= Date.parse(resetsOn);
	const space = clip(workspace, 60);
	const label = kind === "day" ? "daily" : "monthly";
	const used = `$${spent.toFixed(2)} of its $${cap} ${label} cap`;
	const short = share === 100 && spent < cap;
	return compose({
		notice: true,
		subject: short
			? `${space} on ${server} has less than one turn left of its model-key ${label} cap`
			: `${space} on ${server} used ${share}% of its model-key ${label} cap`,
		heading: short
			? `Too little left of the model-key ${label} cap`
			: share === 100
				? `Model-key ${label} cap reached`
				: `${share}% of the model-key ${label} cap used`,
		body: [
			short
				? `${space} on ${server} has used ${used} for ${period}. Less is left than one turn holds.`
				: `${space} on ${server} has used ${share}% of the workspace's model-key ${label} cap for ${period} (${used}).`,
			past
				? `That cap reset on ${resetsOn} (UTC).`
				: share === 100
					? `New turns that use the workspace's own model keys are refused until the cap resets on ${resetsOn} (UTC). Any running turn can finish.`
					: `The cap resets on ${resetsOn} (UTC).`,
			"An owner or admin can change or clear the cap in the workspace's model settings.",
		],
		footer: "You get this email because you own or administer the workspace.",
	});
}

/** To workspace owners when they reach a share of their monthly sandbox minutes. */
export function sandboxMinutesEmail({
	share,
	minutes,
	cap,
	month,
	resetsOn,
	workspace,
	server,
	now = Date.now(),
}: SandboxMinutesPassed & { workspace: string; server: string; now?: number }): Message {
	// Told after its period ended, by a run that crossed into the next one.
	const past = now >= Date.parse(resetsOn);
	const space = clip(workspace, 60);
	const used = `${Number(minutes.toFixed(2))} of ${cap} sandbox minutes`;
	const short = share === 100 && minutes < cap;
	return compose({
		notice: true,
		subject: short
			? `${space} on ${server} has less than one turn left of its sandbox minutes for ${month}`
			: `${space} on ${server} used ${share}% of its sandbox minutes for ${month}`,
		heading: short
			? "Too few sandbox minutes left"
			: share === 100
				? "Monthly sandbox limit reached"
				: `${share}% of sandbox minutes used`,
		body: [
			short
				? `${space} on ${server} has used ${used} this month. Less is left than one turn holds.`
				: `${space} on ${server} has used ${share}% of its monthly allowance (${used}).`,
			past
				? `That allowance reset on ${resetsOn} (UTC).`
				: share === 100
					? `New turns that need a sandbox in this workspace are refused until ${resetsOn} (UTC). Any running turn can finish.`
					: `The monthly allowance resets on ${resetsOn} (UTC).`,
			"Whoever runs this server can raise SANDBOX_MONTHLY_MINUTES to give the workspace more time.",
		],
		footer: "You get this email because you own the workspace.",
	});
}

/** A message whose reader may need a person: `lead` says what for, before the legal notice. */
function composeReachable(lead: string, parts: Parameters<typeof compose>[0]): Message {
	return {
		...compose(parts),
		reachedAt: (notice) => compose({ ...parts, help: { lead, notice } }),
	};
}

function compose({
	subject,
	heading,
	body,
	action,
	footer,
	notice,
	help,
}: {
	help?: { lead: string; notice: string };
	notice?: boolean;
	subject: string;
	heading: string;
	body: string[];
	/** The button, for a message that asks for something. */
	action?: { label: string; url: string };
	footer: string;
}): Message {
	const link = action ? [`${action.label}: ${action.url}`] : [];
	const way = help ? [`${help.lead}, see its legal notice: ${help.notice}`] : [];
	const text = [...body, ...link, footer, ...way, `— ${PRODUCT}`].join("\n\n");
	const reach = help
		? `\n<p style="margin:8px 0 0;font-size:13px;color:#737373">${escapeHtml(help.lead)}, see its <a href="${escapeHtml(help.notice)}" style="color:#525252">legal notice</a>.</p>`
		: "";
	const button = action
		? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:10px 16px;background:#171717;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">${escapeHtml(action.label)}</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#525252">Or paste this link into your browser:<br><span style="word-break:break-all">${escapeHtml(action.url)}</span></p>`
		: "";
	const paragraphs = body
		.map((line) => `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`)
		.join("");
	const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f5f5f5;color:#171717;font:15px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<div style="max-width:480px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<p style="margin:0 0 24px;font-size:13px;font-weight:600;color:#525252">${PRODUCT}</p>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${escapeHtml(heading)}</h1>
${paragraphs}
${button}
<p style="margin:24px 0 0;font-size:13px;color:#737373">${escapeHtml(footer)}</p>${reach}
</div>
</body>
</html>`;
	return { subject: oneLine(subject), text, html, ...(notice && { notice }) };
}

function oneLine(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function clip(value: string, max: number): string {
	const line = oneLine(value);
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}
