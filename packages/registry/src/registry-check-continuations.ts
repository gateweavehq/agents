/**
 * The registry's side of failed check suites (AGT-221): intake is a queue write, and the alarm
 * reads GitHub outside any write before it judges a receipt. Nothing here starts a turn.
 */
import { checkSuiteRuns, GitHubError, pullRequestNow, sharedApp } from "@gateweave/agents-github";
import { and, eq, isNull } from "drizzle-orm";
import {
	type CheckReceipt,
	type CheckReceiptReason,
	checkOptIn,
	claimDueCheckReceipts,
	headAlreadyAdmitted,
	insertCheckReceipt,
	judgeFreshRead,
	ownedPullRequests,
	retryCheckReceipt,
	settleCheckReceipt,
} from "./check-continuations";
import { repositories } from "./db/schema";
import type { ReviewContinuationRepositoryBinding } from "./review-continuation-consent";
import { sameReviewContinuationBinding } from "./review-continuation-consent";
import type { SourceEnv } from "./sources";
import type { Db } from "./state";

export const CHECK_RECEIPTS_PER_ALARM = 3;
/** Longer than the reads take; a receipt whose isolate died is judged again after it. */
const LEASE_MS = 2 * 60 * 1000;
const RETRY_MS = 60 * 1000;
export const CHECK_ATTEMPTS = 5;

export interface CheckSuiteDelivery {
	externalId: string;
	installationId: string;
	/** The token of the installation's linking, as D1 holds it now. */
	connection: string;
	checkSuiteId: string;
	headSha: string;
	deliveryId: string | null;
}

interface Host {
	db: Db;
	env: () => SourceEnv;
	write: <T>(fn: () => T) => T;
	/** The registry's id, which an opt-in is bound to. */
	registryId: string;
	/** False while the workspace moves or once it is deleted. */
	active: () => boolean;
	/** The repository's live connection as the registry knows it, or null. */
	binding: (repositoryId: string) => ReviewContinuationRepositoryBinding | null;
}

export class RegistryCheckContinuations {
	readonly #host: Host;

	constructor(host: Host) {
		this.#host = host;
	}

	/** The workspace's row for a GitHub repository of one installation. */
	#repository(externalId: string, installationId: string) {
		return this.#host.db
			.select({ id: repositories.id, owner: repositories.owner, name: repositories.name })
			.from(repositories)
			.where(
				and(
					eq(repositories.provider, "github"),
					eq(repositories.externalId, externalId),
					eq(repositories.installationId, installationId),
					isNull(repositories.removedAt),
				),
			)
			.get();
	}

	/** The opt-in that holds now, or why none does. */
	#optIn(repositoryId: string) {
		const binding = this.#host.binding(repositoryId);
		if (!binding) return "connection_changed" as const;
		const optIn = checkOptIn(this.#host.db, repositoryId);
		if (!optIn?.enabled) return "opt_in_changed" as const;
		if (
			optIn.registryId !== this.#host.registryId ||
			!sameReviewContinuationBinding({ ...optIn }, binding)
		)
			return "connection_changed" as const;
		return { optIn, binding };
	}

	/**
	 * A receipt for each agent's pull request that had the suite's head, when an admin allowed the
	 * repository. True when one is new. Nothing is read from GitHub here.
	 */
	record(delivery: CheckSuiteDelivery): boolean {
		return this.#host.write(() => {
			if (!this.#host.active()) return false;
			const repository = this.#repository(delivery.externalId, delivery.installationId);
			if (!repository) return false;
			const allowed = this.#optIn(repository.id);
			if (typeof allowed === "string" || allowed.binding.connection !== delivery.connection)
				return false;
			let added = false;
			for (const owned of ownedPullRequests(this.#host.db, delivery.externalId, delivery.headSha)) {
				added =
					insertCheckReceipt(
						this.#host.db,
						{
							repositoryId: repository.id,
							externalId: delivery.externalId,
							pullNumber: owned.number,
							headSha: delivery.headSha,
							checkSuiteId: delivery.checkSuiteId,
							deliveryId: delivery.deliveryId,
							optInRevision: allowed.optIn.revision,
						},
						Date.now(),
					) || added;
			}
			return added;
		});
	}

	/** Judges a few due receipts. */
	async run(): Promise<void> {
		const due = this.#host.write(() =>
			claimDueCheckReceipts(this.#host.db, Date.now(), CHECK_RECEIPTS_PER_ALARM, LEASE_MS),
		);
		// One at a time, so that two suites of one head are coalesced by the first's answer.
		for (const receipt of due) await this.#judge(receipt);
	}

	/** What the registry itself says against the receipt, or what a fresh read needs. */
	#local(receipt: CheckReceipt) {
		const allowed = this.#optIn(receipt.repositoryId);
		if (typeof allowed === "string") return allowed;
		const { optIn } = allowed;
		if (optIn.revision !== receipt.optInRevision) return "opt_in_changed" as const;
		const repository = this.#repository(receipt.externalId, optIn.installationId);
		if (repository?.id !== receipt.repositoryId) return "connection_changed" as const;
		const owned = ownedPullRequests(this.#host.db, receipt.externalId, receipt.headSha).find(
			(pull) => pull.number === receipt.pullNumber,
		);
		if (!owned) return "ownership" as const;
		if (!owned.oracleClean) return "waiting_for_owner" as const;
		if (headAlreadyAdmitted(this.#host.db, receipt)) return "coalesced" as const;
		return { optIn, repository, owned };
	}

	#settle(receipt: CheckReceipt, reason: CheckReceiptReason): void {
		this.#host.write(() => {
			if (this.#host.active()) settleCheckReceipt(this.#host.db, receipt.id, reason, Date.now());
		});
	}

	async #judge(receipt: CheckReceipt): Promise<void> {
		const before = this.#local(receipt);
		if (typeof before === "string") return this.#settle(receipt, before);
		const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = this.#host.env();
		if (!appId || !privateKey) return this.#settle(receipt, "github_unconfigured");
		let pull: Awaited<ReturnType<typeof pullRequestNow>>;
		let checks: Awaited<ReturnType<typeof checkSuiteRuns>>;
		try {
			const token = await sharedApp({ appId, privateKey }).repositoryToken(
				before.optIn.installationId,
				receipt.externalId,
				{ checks: "read", pull_requests: "read" },
			);
			pull = await pullRequestNow(token, before.repository, receipt.pullNumber);
			checks = await checkSuiteRuns(token, before.repository, receipt.checkSuiteId);
		} catch (error) {
			const status = error instanceof GitHubError ? error.status : undefined;
			// The App lacks a permission, or the installation no longer reaches the repository.
			if (
				status !== undefined &&
				[401, 403, 404, 422].includes(status) &&
				!(error as GitHubError).rateLimited
			)
				return this.#settle(receipt, "permission");
			console.error("registry: a failed check suite could not be read", {
				status,
				attempts: receipt.attempts,
			});
			if (receipt.attempts >= CHECK_ATTEMPTS) return this.#settle(receipt, "github_unreachable");
			this.#host.write(() => {
				if (this.#host.active())
					retryCheckReceipt(this.#host.db, receipt.id, Date.now() + RETRY_MS * receipt.attempts);
			});
			return;
		}
		// Everything local again, in the write that ends the receipt: the reads took a while.
		this.#host.write(() => {
			if (!this.#host.active()) return;
			const now = this.#local(receipt);
			const reason =
				typeof now === "string"
					? now
					: (judgeFreshRead(receipt, now.optIn, now.owned, pull, checks) ?? "not_enabled");
			settleCheckReceipt(this.#host.db, receipt.id, reason, Date.now());
		});
	}
}
