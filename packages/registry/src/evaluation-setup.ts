import {
	type AgentSnapshot,
	canonicalEvaluationSetup,
	EVALUATION_RUNNER_POLICY,
	EVALUATION_TOOL_POLICY,
	type EvaluationRuntimePolicy,
	type EvaluationSetupBlock,
	type EvaluationSetupManifest,
	type EvaluationSetupPreview,
	evaluationSetupManifest,
	runStartingRevision,
	type SandboxRepository,
} from "@gateweave/agents-model";
import { and, eq, isNull } from "drizzle-orm";
import * as v from "valibot";
import {
	agentDefinitions,
	agentMcpServers,
	agents,
	assets,
	assetVersions,
	evaluationDrafts,
	runs,
} from "./db/schema";
import { agentRepository, agentSnapshot } from "./definitions";
import { assetHash, stateDigest, textBlobId } from "./hash";
import { getAssetVersion } from "./queries";
import type { Db } from "./state";

/** Repository ID binds the checkout receipt. It is outside the manifest and its digest. */
export type RunEvaluationSetup =
	| { reason: EvaluationSetupBlock }
	| {
			manifest: EvaluationSetupManifest;
			repositoryId: string;
			runtimePolicy?: EvaluationRuntimePolicy;
	  };

type Candidate = {
	stamp: string;
	repository: SandboxRepository;
	manifest: Omit<EvaluationSetupManifest, "digest">;
};

type InstructionPin = EvaluationSetupManifest["instructions"];

/** Versions bind immutable files. A recheck needs the live version identity, not its blobs. */
function liveInstructionPin(db: Db, assetId: string, version: number): InstructionPin | null {
	if (!Number.isSafeInteger(version) || version < 1) return null;
	return (
		db
			.select({
				assetId: assetVersions.assetId,
				version: assetVersions.version,
				hash: assetVersions.hash,
			})
			.from(assetVersions)
			.innerJoin(assets, eq(assets.id, assetVersions.assetId))
			.where(
				and(
					eq(assetVersions.assetId, assetId),
					eq(assetVersions.version, version),
					isNull(assets.removedAt),
				),
			)
			.get() ?? null
	);
}

function instructionVersion(db: Db, assetId: string, version: number) {
	if (!Number.isSafeInteger(version) || version < 1) return null;
	const live = db
		.select({ id: assets.id })
		.from(assets)
		.where(and(eq(assets.id, assetId), isNull(assets.removedAt)))
		.get();
	if (!live) return null;
	const pinned = getAssetVersion(db, assetId, version);
	if (
		!pinned?.files.length ||
		pinned.files.some((file) => file.content === null || textBlobId(file.content) !== file.blob) ||
		assetHash(pinned.files) !== pinned.hash
	)
		return null;
	return pinned;
}

/** Validate bytes for the first candidate. Preparation and admission reuse only its verified pin. */
export function evaluationCandidate(
	db: Db,
	agent: AgentSnapshot,
	verifiedPin?: InstructionPin,
): Candidate | EvaluationSetupBlock {
	if (agent.engine !== "gateweave") return "unsupported-turn";
	if (!agent.sandbox || agent.files) return "sandbox-repository-required";
	if (agent.memory) return "mutable-memory";
	if (agent.anyTarget || agent.allowedTargets?.length) return "target-override";
	const row = db
		.select({ definition: agentDefinitions, name: agents.name, updatedAt: agents.updatedAt })
		.from(agentDefinitions)
		.innerJoin(agents, eq(agentDefinitions.agentId, agents.id))
		.where(and(eq(agentDefinitions.agentId, agent.agentId), isNull(agents.removedAt)))
		.get();
	if (
		!row ||
		row.updatedAt !== agent.updatedAt ||
		row.name !== agent.name ||
		row.definition.provider !== agent.provider ||
		row.definition.model !== agent.model ||
		row.definition.engine !== agent.engine ||
		!row.definition.sandbox ||
		row.definition.files ||
		row.definition.memory ||
		row.definition.anyTarget ||
		row.definition.allowedTargets.length
	)
		return "definition-changed";
	const { instructionsAssetId, instructionsVersion, envSetAssetId, envSetVersion } = row.definition;
	if (envSetAssetId !== null || envSetVersion !== null) return "environment-set";
	if (
		db
			.select({ id: agentMcpServers.assetId })
			.from(agentMcpServers)
			.where(eq(agentMcpServers.agentId, agent.agentId))
			.get()
	)
		return "configured-mcp";
	const repository = agentRepository(db, agent.agentId);
	if (!repository || "problem" in repository) return "sandbox-repository-required";
	if (instructionsAssetId === null || instructionsVersion === null)
		return "instructions-unavailable";
	let pinned: InstructionPin;
	if (verifiedPin) {
		const live = liveInstructionPin(db, instructionsAssetId, instructionsVersion);
		if (!live) return "instructions-unavailable";
		if (live.assetId !== verifiedPin.assetId || live.version !== verifiedPin.version)
			return "definition-changed";
		if (live.hash !== verifiedPin.hash) return "instructions-unavailable";
		pinned = live;
	} else {
		const instruction = instructionVersion(db, instructionsAssetId, instructionsVersion);
		if (!instruction) return "instructions-unavailable";
		if (instruction.files.map((file) => file.content).join("\n\n") !== agent.instructions)
			return "definition-changed";
		pinned = instruction;
	}
	return {
		stamp: JSON.stringify([row, repository, pinned.hash]),
		repository,
		manifest: {
			version: 1,
			engine: agent.engine,
			provider: agent.provider,
			model: agent.model,
			instructions: { assetId: pinned.assetId, version: pinned.version, hash: pinned.hash },
			toolPolicy: EVALUATION_TOOL_POLICY,
			runnerPolicy: EVALUATION_RUNNER_POLICY,
		},
	};
}

export function sealEvaluationSetup(candidate: Candidate): RunEvaluationSetup {
	const manifest = v.safeParse(evaluationSetupManifest, {
		...candidate.manifest,
		digest: stateDigest(canonicalEvaluationSetup(candidate.manifest)),
	});
	return manifest.success
		? { manifest: manifest.output, repositoryId: candidate.repository.externalId }
		: { reason: "capture-unavailable" };
}

/**
 * The digest a case run of this agent would capture now, to tell whether a case has run with its
 * setup. Null when the setup cannot be captured, so no case can be run with it.
 */
export function currentSetupDigest(db: Db, agentId: string): string | null {
	const agent = agentSnapshot(db, agentId);
	if (!agent) return null;
	const candidate = evaluationCandidate(db, agent);
	if (typeof candidate === "string") return null;
	const setup = sealEvaluationSetup(candidate);
	return "manifest" in setup ? setup.manifest.digest : null;
}

export function getEvaluationSetup(db: Db, runId: string): EvaluationSetupPreview | null {
	const row = db
		.select({
			setup: runs.evaluationSetup,
			revision: runs.startingRevision,
			conversation: runs.conversationId,
		})
		.from(evaluationDrafts)
		.innerJoin(runs, eq(runs.id, evaluationDrafts.runId))
		.where(eq(evaluationDrafts.runId, runId))
		.get();
	if (!row) return null;
	const blocked = (reason: EvaluationSetupBlock): EvaluationSetupPreview => ({
		status: "blocked",
		reason,
	});
	if (!row.conversation) return blocked("conversation-removed");
	if (!row.setup) return blocked("historical");
	if ("reason" in row.setup) return blocked(row.setup.reason);
	const parsed = v.safeParse(evaluationSetupManifest, row.setup.manifest);
	if (
		!parsed.success ||
		stateDigest(canonicalEvaluationSetup(parsed.output)) !== parsed.output.digest
	)
		return blocked("policy-mismatch");
	const { instructions } = parsed.output;
	if (
		instructionVersion(db, instructions.assetId, instructions.version)?.hash !== instructions.hash
	)
		return blocked("instructions-unavailable");
	const revision = v.safeParse(runStartingRevision, row.revision);
	if (!revision.success) return blocked("checkout-missing");
	if (row.setup.repositoryId !== revision.output.repositoryId) return blocked("checkout-mismatch");
	if (
		row.setup.runtimePolicy?.toolPolicy !== parsed.output.toolPolicy ||
		row.setup.runtimePolicy?.runnerPolicy !== parsed.output.runnerPolicy
	)
		return blocked("policy-mismatch");
	return { status: "pinnable", manifest: parsed.output, startingRevision: revision.output };
}
