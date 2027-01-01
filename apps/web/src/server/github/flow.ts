/**
 * Connecting a workspace to GitHub, and keeping it in step afterwards.
 *
 * 1. An admin opens /api/github/install. It sends them to install the app on GitHub, carrying a
 *    signed state that names the workspace.
 * 2. GitHub sends them to /api/github/setup with the installation's id. Anyone can call that URL
 *    with any id, so the id is not trusted yet: the admin is sent on to authorize the app.
 * 3. GitHub sends them to /api/github/callback with a code. The app trades it for a user token,
 *    checks that this person controls the installation's account (it is their personal account,
 *    or they are an admin of its organization), and only then links it to the workspace and
 *    lists its repositories. Seeing the installation is not enough: GitHub lists it for anyone
 *    with access to one of its repositories. The token is not kept.
 *
 * Webhooks then report installs, uninstalls and changes to the repositories the app reaches;
 * pushes, which queue a scan of the repository when they reach its default branch; and pull
 * requests, so the registry knows when one that applies a setup is merged or closed. A flagged
 * one marked ready without its why is made a draft again.
 */
import { env } from "cloudflare:workers";
import {
	authorizeUrl,
	branchHead,
	CHECK_EVIDENCE_STATUS_CONTEXT,
	controlsInstallation,
	convertPullRequestToDraft,
	createCommitStatus,
	exchangeCode,
	GitHubError,
	pkcePair,
	pullRequest,
	readCommit,
	userInstallations,
	verifyWebhook,
	type WebhookPayload,
	webhookPayload,
} from "@gateweave/agents-github";
import { canonicalGitHubId, githubReviewSubmissionTime } from "@gateweave/agents-model";
import { FAILED_CONCLUSIONS } from "@gateweave/agents-registry";
import * as v from "valibot";
import { isAdmin } from "#/lib/roles";
import { db, getAuth } from "../auth";
import { readText } from "../body";
import { findRegistry } from "../registry";
import { findMembership, findMembershipById } from "../workspaces";
import { github } from "./config";
import {
	connectionToken,
	findInstallation,
	type LinkedInstallation,
	linkInstallation,
	syncInstallation,
	unlinkInstallation,
} from "./installations";
import { FLOW_LIFETIME_MS, readState, signState } from "./state";

/** How the flow ended, shown on the workspace's GitHub settings. */
export type ConnectResult =
	"connected" | "unlisted" | "denied" | "taken" | "requested" | "failed" | "forbidden";

const PKCE_COOKIE = "github_pkce";
const VERIFY_LIFETIME_MS = 10 * 60 * 1000;
const INSTALLATION_ID = /^\d{1,20}$/;
const NO_COMMIT = "0".repeat(40);
const CONVERSATION_BRANCH =
	/^gateweave\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Runs a call to GitHub again after a 5xx or a 429. GitHub does not redeliver a webhook by
 * itself, so one passing fault would otherwise be the last word. The waits are short: GitHub
 * counts a delivery as failed after ten seconds.
 */
async function again<T>(call: () => Promise<T>): Promise<T> {
	for (const wait of [500, 2_000]) {
		try {
			return await call();
		} catch (error) {
			const passing = error instanceof GitHubError && (error.status >= 500 || error.status === 429);
			if (!passing) throw error;
			await new Promise((resolve) => setTimeout(resolve, wait));
		}
	}
	return call();
}

interface EvidenceTarget {
	owner: string;
	name: string;
	missingWhy: boolean | null;
}

// Merge-group statuses describe a different commit and retain their two-parent qualification.
async function writeEvidenceStatus(
	config: NonNullable<ReturnType<typeof github>>,
	linked: LinkedInstallation,
	target: EvidenceTarget,
	input: { repositoryId: string; number: number; commit: string; branch: string },
): Promise<void> {
	const token = await config.app.repositoryToken(linked.id, input.repositoryId, {
		statuses: "write",
	});
	const gated = CONVERSATION_BRANCH.test(input.branch);
	const state = !gated
		? "success"
		: target.missingWhy === null
			? "pending"
			: target.missingWhy
				? "failure"
				: "success";
	const description = !gated
		? "No Gateweave check-edit evidence is required"
		: target.missingWhy === null
			? "Gateweave is still recording check-edit evidence"
			: target.missingWhy
				? "Gateweave is missing the check-edit evidence's why"
				: "Gateweave recorded the check-edit evidence";
	await createCommitStatus(token, target, input.commit, {
		state,
		description,
		targetUrl: `https://github.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}/pull/${input.number}`,
		context: CHECK_EVIDENCE_STATUS_CONTEXT,
	});
}
async function syncPullRequestEvidenceStatus(
	registry: Awaited<ReturnType<typeof findRegistry>>,
	repository: { id: string; full_name?: string | undefined },
	pull: NonNullable<WebhookPayload["pull_request"]>,
): Promise<boolean> {
	if (!pull.head?.sha || !pull.head.ref?.trim()) return false;
	const result = await registry.publishEvidenceStatus(repository.id, pull.head.sha, pull.number);
	if (result === "moving")
		throw new Error("The workspace is moving; redeliver this webhook after relocation");
	return result === "accepted";
}

async function writeUnverifiableMergeGroupStatus(
	config: NonNullable<ReturnType<typeof github>>,
	linked: LinkedInstallation,
	target: { owner: string; name: string },
	repositoryId: string,
	commit: string,
	description: string,
): Promise<void> {
	const token = await config.app.repositoryToken(linked.id, repositoryId, { statuses: "write" });
	await createCommitStatus(token, target, commit, {
		state: "error",
		description,
		context: CHECK_EVIDENCE_STATUS_CONTEXT,
	});
}

export async function startInstall(request: Request): Promise<Response> {
	const config = github();
	if (!config) return new Response("GitHub is not set up on this server", { status: 404 });
	const url = new URL(request.url);
	const session = await getAuth().api.getSession({ headers: request.headers });
	if (!session) return redirect(`/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	const slug = url.searchParams.get("workspace") ?? "";
	const membership = await findMembership(db, slug, session.user.id);
	if (!membership) return new Response("Not found", { status: 404 });
	if (!isAdmin(membership.role)) return redirect(settingsPath(slug, "forbidden"));
	const state = await signState({
		step: "install",
		workspaceId: membership.workspaceId,
		userId: session.user.id,
		expiresAt: Date.now() + FLOW_LIFETIME_MS,
	});
	const install = new URL(
		`https://github.com/apps/${encodeURIComponent(config.slug)}/installations/new`,
	);
	install.searchParams.set("state", state);
	return redirect(install.href);
}

export async function finishInstall(request: Request): Promise<Response> {
	const config = github();
	if (!config) return new Response("GitHub is not set up on this server", { status: 404 });
	const url = new URL(request.url);
	const session = await getAuth().api.getSession({ headers: request.headers });
	if (!session) return redirect(`/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	const state = await readState(url.searchParams.get("state"), "install");
	const installationId = url.searchParams.get("installation_id") ?? "";
	const membership =
		state?.userId === session.user.id
			? await findMembershipById(db, state.workspaceId, session.user.id)
			: null;

	if (!state || !membership || !isAdmin(membership.role)) {
		// GitHub also sends people here after they change the app's settings on GitHub, with no
		// state of ours. Webhooks bring those changes in; this only finds them a page to land on.
		const linked = INSTALLATION_ID.test(installationId)
			? await findInstallation(installationId)
			: undefined;
		const member = linked && (await findMembershipById(db, linked.workspaceId, session.user.id));
		return redirect(member ? settingsPath(member.slug) : "/");
	}
	// An organization member without rights to install asked an owner to approve it.
	if (url.searchParams.get("setup_action") === "request") {
		return redirect(settingsPath(membership.slug, "requested"));
	}
	if (!INSTALLATION_ID.test(installationId)) {
		return redirect(settingsPath(membership.slug, "failed"));
	}

	const { verifier, challenge } = await pkcePair();
	const verify = await signState({
		step: "verify",
		workspaceId: state.workspaceId,
		userId: session.user.id,
		installationId,
		expiresAt: Date.now() + VERIFY_LIFETIME_MS,
	});
	const response = redirect(
		authorizeUrl(config.oauth, { redirectUri: callbackUrl(request), state: verify, challenge }),
	);
	response.headers.append(
		"set-cookie",
		cookie(request, PKCE_COOKIE, verifier, VERIFY_LIFETIME_MS / 1000),
	);
	return response;
}

export async function finishVerify(request: Request): Promise<Response> {
	const config = github();
	if (!config) return new Response("GitHub is not set up on this server", { status: 404 });
	const url = new URL(request.url);
	const session = await getAuth().api.getSession({ headers: request.headers });
	const state = await readState(url.searchParams.get("state"), "verify");
	const membership =
		session && state?.userId === session.user.id
			? await findMembershipById(db, state.workspaceId, session.user.id)
			: null;
	if (!state?.installationId || !membership || !isAdmin(membership.role)) return redirect("/");

	const finish = (result: ConnectResult) => {
		const response = redirect(settingsPath(membership.slug, result));
		response.headers.append("set-cookie", cookie(request, PKCE_COOKIE, "", 0));
		return response;
	};
	const code = url.searchParams.get("code");
	const verifier = readCookie(request, PKCE_COOKIE);
	if (!code || !verifier) return finish("failed");

	try {
		const token = await exchangeCode(config.oauth, {
			code,
			redirectUri: callbackUrl(request),
			verifier,
		});
		// GitHub lists every installation the person can see any repository of, so being listed is
		// not enough: only the account's owner, or an admin of its organization, may link it.
		const listed = (await userInstallations(token)).find(({ id }) => id === state.installationId);
		if (!listed || !(await controlsInstallation(token, listed))) return finish("denied");
		const installation = await config.app.installation(state.installationId);
		// state.userId is the signed-in user, checked above.
		const outcome = await linkInstallation(state.workspaceId, installation, state.userId);
		if (outcome === "taken") return finish("taken");
		if (outcome === "linked") {
			const { auditFor } = await import("../audit");
			await auditFor({
				user: { id: state.userId },
				membership: { workspaceId: state.workspaceId },
			})({
				action: "github.connected",
				target: { type: "github", id: String(installation.id), label: installation.account.login },
			});
		}
		const linked = await findInstallation(installation.id);
		if (linked) {
			try {
				await again(() => syncInstallation(linked));
			} catch (error) {
				// The link is made, so "did not work" would be wrong. The settings page reads again.
				console.error("github: the repositories were not read", error);
				return finish("unlisted");
			}
		}
		return finish("connected");
	} catch (error) {
		console.error("github: connecting failed", error);
		return finish("failed");
	}
}

/** GitHub's own ceiling for a webhook delivery's payload. */
export const GITHUB_WEBHOOK_BYTES = 25 * 1024 * 1024;

/**
 * A webhook from GitHub. Only signed deliveries for linked installations do anything; the
 * rest are acknowledged and dropped.
 */
export async function receiveWebhook(request: Request): Promise<Response> {
	const config = github();
	if (!config) return new Response(null, { status: 404 });
	// GitHub sends at most 25 MB; anything larger is not from it and is not read to the end (SEC-141).
	const body = await readText(request, GITHUB_WEBHOOK_BYTES);
	if (body === null) return new Response("The body is too large", { status: 413 });
	const signature = request.headers.get("x-hub-signature-256");
	if (!(await verifyWebhook(config.webhookSecret, body, signature))) {
		return new Response("Bad signature", { status: 401 });
	}
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return new Response("Not JSON", { status: 400 });
	}
	const parsed = v.safeParse(webhookPayload, json);
	const installationId = parsed.success ? parsed.output.installation?.id : undefined;
	const linked = installationId ? await findInstallation(installationId) : undefined;
	if (!parsed.success || !linked) return new Response(null, { status: 202 });

	const event = request.headers.get("x-github-event");
	const deliveryId = request.headers.get("x-github-delivery");
	try {
		return await handleEvent(event, deliveryId, parsed.output, linked, config);
	} catch (error) {
		// GitHub does not send it again by itself: a person redelivers it from the app's settings,
		// and the audit log is where the workspace's admins learn that there is one to redeliver.
		console.error("github: webhook failed", error);
		await noteFailedDelivery(linked, event, deliveryId);
		return new Response("Failed", { status: 502 });
	}
}

/** Nothing of a suspended installation can be read, so the workspace's log says when and why. */
async function noteSuspension(
	linked: LinkedInstallation,
	action: "github.suspended" | "github.unsuspended",
): Promise<void> {
	const { recordAudit } = await import("../audit");
	await recordAudit(db, linked.workspaceId, null, {
		action,
		target: { type: "github", id: linked.id, label: linked.accountLogin },
	});
}

async function noteFailedDelivery(
	linked: LinkedInstallation,
	event: string | null,
	deliveryId: string | null,
): Promise<void> {
	try {
		const { recordAudit } = await import("../audit");
		await recordAudit(db, linked.workspaceId, null, {
			action: "github.deliveryFailed",
			target: { type: "github", id: linked.id, label: linked.accountLogin },
			detail: {
				delivery: deliveryId?.slice(0, 100) ?? null,
				event: event?.slice(0, 100) ?? null,
			},
		});
	} catch (error) {
		console.error("github: a failed delivery was not recorded", error);
	}
}

async function handleEvent(
	event: string | null,
	deliveryId: string | null,
	payload: WebhookPayload,
	linked: LinkedInstallation,
	config: NonNullable<ReturnType<typeof github>>,
): Promise<Response> {
	const { action, ref, after, repository } = payload;
	switch (event) {
		case "installation":
			if (action === "deleted") {
				await unlinkInstallation(linked);
				return new Response(null, { status: 204 });
			}
			// A suspended installation has no access; its repositories stay until it comes back.
			if (action === "suspend") {
				await noteSuspension(linked, "github.suspended");
				return new Response(null, { status: 202 });
			}
			if (action === "unsuspend") await noteSuspension(linked, "github.unsuspended");
			await syncInstallation(linked);
			return new Response(null, { status: 204 });
		case "installation_repositories":
		case "installation_target":
		case "repository":
			await syncInstallation(linked);
			return new Response(null, { status: 204 });
		case "push":
			// Only the default branch is scanned. A push that deletes the branch has nothing to read.
			if (!repository || ref !== `refs/heads/${repository.default_branch}` || after === NO_COMMIT) {
				return new Response(null, { status: 202 });
			}
			await (await findRegistry(db, linked.workspaceId)).requestScanOf("github", repository.id);
			return new Response(null, { status: 204 });
		case "pull_request": {
			const pull = payload.pull_request;
			if (!repository || !pull) return new Response(null, { status: 202 });
			const registry = await findRegistry(db, linked.workspaceId);
			let evidenceSynced = false;
			if (
				action === "opened" ||
				action === "reopened" ||
				action === "synchronize" ||
				action === "ready_for_review" ||
				action === "closed"
			) {
				evidenceSynced = await syncPullRequestEvidenceStatus(registry, repository, pull);
				if (
					action === "synchronize" &&
					pull.head?.ref?.trim() &&
					payload.before &&
					/^[0-9a-f]{40}$/.test(payload.before) &&
					payload.before !== NO_COMMIT &&
					payload.before !== pull.head?.sha
				) {
					const old = await registry.enqueueEvidenceStatus(
						repository.id,
						payload.before,
						pull.number,
					);
					if (old === "moving")
						throw new Error("The workspace is moving; redeliver this webhook after relocation");
				}
			}
			if (action === "ready_for_review") {
				if (pull.draft !== false || !pull.head) return new Response(null, { status: 202 });
				const { sha } = pull.head;
				const awaitingEvidence = () =>
					registry.pullRequestNeedingEvidence(repository.id, pull.number, sha);
				const target = await awaitingEvidence();
				if (!target) return new Response(null, { status: 202 });
				const token = await config.app.repositoryToken(linked.id, repository.id, {
					pull_requests: "write",
				});
				const current = await pullRequest(token, target, pull.number);
				if (
					!current?.nodeId ||
					current.state !== "open" ||
					current.draft !== false ||
					current.head !== sha ||
					!(await awaitingEvidence())
				)
					return new Response(null, { status: 202 });
				await convertPullRequestToDraft(token, current.nodeId);
				return new Response(null, { status: 204 });
			}
			// Close, reopen and synchronize can each be the first event after a missed lifecycle
			// change, so the other actions are not worth a registry call.
			if (action !== "closed" && action !== "reopened" && action !== "synchronize") {
				return new Response(null, { status: evidenceSynced ? 204 : 202 });
			}
			// A signed merge is terminal, so it is safe even when the provider cannot be read.
			if (action === "closed" && pull.merged === true) {
				const known = await registry.recordPullRequest(
					"github",
					repository.id,
					pull.number,
					"merged",
					Date.now(),
				);
				return new Response(null, { status: known || evidenceSynced ? 204 : 202 });
			}
			// The signed event says something changed, but only the provider's current object orders
			// close and reopen redeliveries. Without its update time there is no ordering proof.
			let targetName: { owner: string; name: string } | null = null;
			const [owner, name] = repository.full_name?.split("/") ?? [];
			if (owner && name) targetName = { owner, name };
			if (!targetName) {
				const knownRepository = (await registry.listRepositories()).find(
					(found) => found.provider === "github" && found.externalId === repository.id,
				);
				if (knownRepository)
					targetName = { owner: knownRepository.owner, name: knownRepository.name };
			}
			const observation = await registry.beginPullRequestObservation(
				"github",
				repository.id,
				pull.number,
				connectionToken(linked),
			);
			let current: Awaited<ReturnType<typeof pullRequest>> | undefined;
			if (targetName && observation !== null) {
				try {
					const token = await config.app.repositoryToken(linked.id, repository.id, {
						pull_requests: "read",
					});
					current = await pullRequest(token, targetName, pull.number);
				} catch {
					current = undefined;
				}
			}
			if (observation === null) return new Response(null, { status: 202 });
			if (!current || current.updatedAt === undefined) {
				await registry.enqueuePullRequestReconciliation(
					"github",
					repository.id,
					linked.id,
					pull.number,
					connectionToken(linked),
					observation,
				);
				return new Response(null, { status: 202 });
			}
			const known = await registry.recordPullRequest(
				"github",
				repository.id,
				pull.number,
				current.state,
				current.updatedAt,
				observation ?? undefined,
			);
			return new Response(null, { status: known || evidenceSynced ? 204 : 202 });
		}
		case "merge_group": {
			const group = payload.merge_group;
			if (!repository?.full_name || !group || action !== "checks_requested") {
				return new Response(null, { status: 202 });
			}
			const [owner, name] = repository.full_name.split("/");
			if (!owner || !name) return new Response(null, { status: 202 });
			const targetName = { owner, name };
			const token = await again(() =>
				config.app.repositoryToken(linked.id, repository.id, {
					contents: "read",
					pull_requests: "read",
					statuses: "write",
				}),
			);
			const fail = (description: string) =>
				again(() =>
					writeUnverifiableMergeGroupStatus(
						config,
						linked,
						targetName,
						repository.id,
						group.head_sha,
						description,
					),
				);
			const registry = await findRegistry(db, linked.workspaceId);
			const known = (await registry.listRepositories()).some(
				(found) =>
					found.provider === "github" &&
					found.externalId === repository.id &&
					found.installationId === linked.id &&
					found.owner === owner &&
					found.name === name,
			);
			if (!known) {
				await fail("Gateweave could not verify the merge group's installed repository");
				return new Response(null, { status: 204 });
			}
			const baseRef = group.base_ref;
			const baseBranch = baseRef?.match(/^refs\/heads\/(.+)$/)?.[1];
			const queuePrefix = baseBranch && `refs/heads/gh-readonly-queue/${baseBranch}/`;
			const suffix =
				queuePrefix && group.head_ref.startsWith(queuePrefix)
					? group.head_ref.slice(queuePrefix.length)
					: "";
			const number = Number(/^pr-([1-9]\d*)-[0-9a-f]{40}$/.exec(suffix)?.[1]);
			if (!baseBranch || !Number.isSafeInteger(number) || number <= 0) {
				await fail("Gateweave could not tell which pull request the merge group holds");
				return new Response(null, { status: 204 });
			}
			let current: Awaited<ReturnType<typeof pullRequest>>;
			try {
				current = await again(() => pullRequest(token, targetName, number));
			} catch {
				await fail("Gateweave could not read the merge group's pull request");
				return new Response(null, { status: 204 });
			}
			if (!current) {
				await fail("Gateweave could not read the merge group's pull request");
				return new Response(null, { status: 204 });
			}
			if (current.state !== "open" || current.draft !== false || current.baseRef !== baseBranch) {
				await fail("The merge group does not match an open pull request on its base branch");
				return new Response(null, { status: 204 });
			}
			let qualified = false;
			try {
				const [base, queue, mergeCommit] = await again(() =>
					Promise.all([
						branchHead(token, targetName, baseBranch),
						branchHead(token, targetName, group.head_ref.slice("refs/heads/".length)),
						readCommit(token, targetName, group.head_sha),
					]),
				);
				const [firstParent, secondParent] = mergeCommit.parents;
				qualified =
					base.commit === group.base_sha &&
					queue.commit === group.head_sha &&
					mergeCommit.parents.length === 2 &&
					firstParent !== secondParent &&
					firstParent === base.commit &&
					secondParent === current.head;
			} catch {
				await fail("Gateweave could not verify the merge group's live GitHub metadata");
				return new Response(null, { status: 204 });
			}
			if (!qualified) {
				await fail("The merge group does not exactly hold the pull request's current head");
				return new Response(null, { status: 204 });
			}
			if (!CONVERSATION_BRANCH.test(current.headRef)) {
				const input = {
					repositoryId: repository.id,
					number,
					commit: group.head_sha,
					branch: current.headRef,
				};
				await again(() =>
					writeEvidenceStatus(config, linked, { ...targetName, missingWhy: false }, input),
				);
				return new Response(null, { status: 204 });
			}
			const head = current.head;
			const input = {
				repositoryId: repository.id,
				number,
				commit: group.head_sha,
				branch: current.headRef,
			};
			await again(async () => {
				// Read again for each try: another delivery may have written newer evidence meanwhile.
				const target =
					(await registry.pullRequestEvidence(repository.id, number, head)) ??
					({ ...targetName, missingWhy: null } satisfies EvidenceTarget);
				await writeEvidenceStatus(config, linked, target, input);
			});
			return new Response(null, { status: 204 });
		}
		case "check_suite": {
			// A queue write only (AGT-221): the registry's alarm reads GitHub, and nothing is started.
			// The payload's `pull_requests` is not read: the registry finds the pull request by the
			// head its own runs left.
			const suite = payload.check_suite;
			if (
				!repository ||
				!suite ||
				action !== "completed" ||
				!FAILED_CONCLUSIONS.has(suite.conclusion ?? "") ||
				!v.is(canonicalGitHubId, suite.id)
			) {
				return new Response(null, { status: 202 });
			}
			const recorded = await (await findRegistry(db, linked.workspaceId)).recordCheckSuite({
				externalId: repository.id,
				installationId: linked.id,
				connection: connectionToken(linked),
				checkSuiteId: suite.id,
				headSha: suite.head_sha,
				deliveryId: deliveryId?.slice(0, 100) || null,
			});
			return new Response(null, { status: recorded ? 204 : 202 });
		}
		case "pull_request_review": {
			// Extraction only: a signed submitted changes-requested review by a human leaves a
			// durable receipt. Nothing is admitted or started from it, and the text is never read.
			const review = payload.review;
			if (
				!repository ||
				!review ||
				action !== "submitted" ||
				review.state !== "changes_requested" ||
				!review.commit_id ||
				!review.user ||
				review.user.type !== "User" ||
				!payload.pull_request
			) {
				return new Response(null, { status: 202 });
			}
			// Malformed provider ids are no evidence: drop rather than fail downstream.
			if (!v.is(canonicalGitHubId, review.id) || !v.is(canonicalGitHubId, review.user.id)) {
				return new Response(null, { status: 202 });
			}
			const submission = v.safeParse(githubReviewSubmissionTime, review.submitted_at);
			const recorded = await (await findRegistry(db, linked.workspaceId)).recordPullRequestReview(
				"github",
				repository.id,
				linked.id,
				payload.pull_request.number,
				review.commit_id,
				review.id,
				review.user.id,
				connectionToken(linked),
				submission.success ? submission.output : null,
			);
			return new Response(null, { status: recorded ? 204 : 202 });
		}
		default:
			return new Response(null, { status: 202 });
	}
}

function settingsPath(slug: string, result?: ConnectResult) {
	const path = `/${encodeURIComponent(slug)}/settings/github`;
	return result ? `${path}?github=${result}` : path;
}

/** Where GitHub sends people back to. It must be the app's registered callback URL. */
function callbackUrl(request: Request) {
	const origin = env.BETTER_AUTH_URL
		? new URL(env.BETTER_AUTH_URL).origin
		: new URL(request.url).origin;
	return `${origin}/api/github/callback`;
}

function redirect(location: string) {
	return new Response(null, { status: 302, headers: { location } });
}

function cookie(request: Request, name: string, value: string, maxAge: number) {
	const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
	return `${name}=${value}; Path=/api/github; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

function readCookie(request: Request, name: string): string | null {
	for (const part of (request.headers.get("cookie") ?? "").split(";")) {
		const [key, ...value] = part.trim().split("=");
		if (key === name) return value.join("=") || null;
	}
	return null;
}
