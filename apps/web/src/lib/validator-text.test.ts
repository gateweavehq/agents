import { ZodShapedError, zodParse } from "@gateweave/agents-model/schema";
import { describe, expect, it } from "vitest";
import { trackConnectedSearch } from "#/components/registry/track-connect-notice";
import { agentsPageSearch } from "#/components/registry/track-sources";
import { auditLogInput } from "./audit";
import { chatAgentInput, chatConversationInput, chatTeamInput } from "./chat";
import { codeReaderSubjectInput, codeReaderTargetInput } from "./code-readers";
import {
	envSecretRemoveInput,
	envSecretSetInput,
	envSetCreateInput,
	envSetEditFormInput,
} from "./environment";
import { githubDisconnectInput } from "./github";
import { gitlabConnectInput, gitlabConnectionAction } from "./gitlab";
import { toolCallsInput } from "./mcp-call-ledger";
import { invitationIdInput } from "./members";
import {
	memoryCreateInput,
	memoryEditSaveInput,
	memoryListInput,
	memoryTargetInput,
} from "./memory";
import { clientIdInput, consentRequestInput } from "./oauth";
import { modelKeyCapsSaveInput, providerKeySaveInput, providerKeyTargetInput } from "./providers";
import { reviewSetupFormInput } from "./pull-request-review";
import {
	agentChecksInput,
	agentCreateInput,
	agentPinMoveInput,
	agentUpdateInput,
	assetReadInput,
	autoAcceptInput,
	libraryAddInput,
	libraryEditFormInput,
	libraryWriteInput,
	mcpServerCreateInput,
	mcpServerEditFormInput,
	projectCreateInput,
	projectRepositoriesInput,
	projectUpdateInput,
	providerInput,
	readyMadeSetupInput,
	repositoryChecksSaveInput,
	reviewContinuationConsentInput,
	setupCreateInput,
	setupPinsSetInput,
	setupRepositoryInput,
	setupUpdateInput,
	teamCreateInput,
	teamGraphSetInput,
	teamUpdateInput,
	toolPinAcceptInput,
	toolRuleCreateInput,
	toolRuleEditInput,
	toolRuleListInput,
	versionDiffInput,
} from "./registry";
import {
	runDraftInput,
	runExpectationInput,
	runReplayInput,
	runRowInput,
	runsPageInput,
	runVerifyInput,
} from "./runs";
import { telemetryRemoveInput, telemetrySetInput, telemetrySlugInput } from "./telemetry";
import { trackConnectFormInput } from "./track-connect";
import {
	trackSourceBeginInput,
	trackSourceDisconnectInput,
	trackSourceListInput,
} from "./track-sources";
import { trackTriageFormInput } from "./track-triage";
import { trackWorkFormInput } from "./track-work";
import {
	triggerCreateInput,
	triggerDeleteInput,
	triggerListInput,
	triggerMailCreateInput,
	triggerSecretReplaceInput,
	triggerUpdateInput,
} from "./triggers";
import { rowOf, workspaceSlug, zodShapedValidator } from "./validator";
import agentRecorded from "./validator-agent-text.cases.json" with { type: "json" };
import chatRecorded from "./validator-chat-text.cases.json" with { type: "json" };
import envRecorded from "./validator-env-text.cases.json" with { type: "json" };
import gitlabRecorded from "./validator-gitlab-text.cases.json" with { type: "json" };
import libraryRecorded from "./validator-library-text.cases.json" with { type: "json" };
import mcpRecorded from "./validator-mcp-text.cases.json" with { type: "json" };
import projectRecorded from "./validator-project-text.cases.json" with { type: "json" };
import providerRecorded from "./validator-provider-text.cases.json" with { type: "json" };
import registryRecorded from "./validator-registry-text.cases.json" with { type: "json" };
import reviewRecorded from "./validator-review-text.cases.json" with { type: "json" };
import rulesRecorded from "./validator-rules-text.cases.json" with { type: "json" };
import runRowsRecorded from "./validator-run-rows-text.cases.json" with { type: "json" };
import runsRecorded from "./validator-runs-text.cases.json" with { type: "json" };
import searchesRecorded from "./validator-searches-text.cases.json" with { type: "json" };
import setupRecorded from "./validator-setup-text.cases.json" with { type: "json" };
import teamRecorded from "./validator-team-text.cases.json" with { type: "json" };
import recorded from "./validator-text.cases.json" with { type: "json" };
import { type InputName, inputCases } from "./validator-text.corpus";
import trackRecorded from "./validator-track-text.cases.json" with { type: "json" };
import triggerRecorded from "./validator-trigger-text.cases.json" with { type: "json" };
import webLibRecorded from "./validator-web-lib-text.cases.json" with { type: "json" };
import { wikiPageInput, wikiStartSaveInput } from "./wiki";

type Answer = { input: InputName; message?: string; output?: unknown };

const SCHEMAS = {
	workspaceSlug,
	invitationId: invitationIdInput,
	githubDisconnect: githubDisconnectInput,
	memoryList: memoryListInput,
	memoryCreate: memoryCreateInput,
	memoryEdit: memoryEditSaveInput,
	memoryTarget: memoryTargetInput,
	wikiPage: wikiPageInput,
	wikiStart: wikiStartSaveInput,
	repositoryChecksSave: repositoryChecksSaveInput,
	reviewContinuationConsent: reviewContinuationConsentInput,
	agentCreate: agentCreateInput,
	agentUpdate: agentUpdateInput,
	agentPinMove: agentPinMoveInput,
	reviewSetup: reviewSetupFormInput,
	triggerList: triggerListInput,
	triggerCreate: triggerCreateInput,
	triggerUpdate: triggerUpdateInput,
	triggerDelete: triggerDeleteInput,
	triggerSecretReplace: triggerSecretReplaceInput,
	triggerMailCreate: triggerMailCreateInput,
	mcpServerCreate: mcpServerCreateInput,
	mcpServerEdit: mcpServerEditFormInput,
	telemetrySet: telemetrySetInput,
	trackTriage: trackTriageFormInput,
	trackWork: trackWorkFormInput,
	trackConnect: trackConnectFormInput,
	trackSourceBegin: trackSourceBeginInput,
	trackSourceDisconnect: trackSourceDisconnectInput,
	trackSourceList: trackSourceListInput,
	providerKeySave: providerKeySaveInput,
	modelKeyCapsSave: modelKeyCapsSaveInput,
	providerKeyCheck: providerKeyTargetInput,
	envSetCreate: envSetCreateInput,
	envSetEdit: envSetEditFormInput,
	envSecretSet: envSecretSetInput,
	envSecretRemove: envSecretRemoveInput,
	gitlabConnect: gitlabConnectInput,
	gitlabConnectionAction,
	teamCreate: teamCreateInput,
	teamUpdate: teamUpdateInput,
	teamGraphSet: teamGraphSetInput,
	projectCreate: projectCreateInput,
	projectUpdate: projectUpdateInput,
	libraryAdd: libraryAddInput,
	libraryWrite: libraryWriteInput,
	libraryEdit: libraryEditFormInput,
	setupCreate: setupCreateInput,
	setupUpdate: setupUpdateInput,
	setupPinsSet: setupPinsSetInput,
	toolCalls: toolCallsInput,
	runsPage: runsPageInput,
	registryRow: rowOf("agentId"),
	registryBareRow: rowOf("id"),
	providerPick: providerInput,
	assetRead: assetReadInput,
	projectRepositories: projectRepositoriesInput,
	versionDiff: versionDiffInput,
	readyMadeSetup: readyMadeSetupInput,
	setupRepository: setupRepositoryInput,
	agentChecks: agentChecksInput,
	autoAccept: autoAcceptInput,
	toolPinAccept: toolPinAcceptInput,
	toolRuleList: toolRuleListInput,
	toolRuleCreate: toolRuleCreateInput,
	toolRuleEdit: toolRuleEditInput,
	trackConnectedSearch,
	agentsPageSearch,
	chatConversation: chatConversationInput,
	chatAgent: chatAgentInput,
	chatTeam: chatTeamInput,
	runRow: runRowInput,
	runDraft: runDraftInput,
	runExpectation: runExpectationInput,
	runVerify: runVerifyInput,
	runReplay: runReplayInput,
	runExpectationLimit: runExpectationInput,
	telemetrySlug: telemetrySlugInput,
	telemetryRemove: telemetryRemoveInput,
	auditLog: auditLogInput,
	consentRequest: consentRequestInput,
	oauthClientId: clientIdInput,
	codeReaderTarget: codeReaderTargetInput,
	codeReaderSubject: codeReaderSubjectInput,
} as const;

/** What a server function got, or the message its refusal sent: TanStack Start's execValidator. */
async function answer(input: InputName, value: unknown): Promise<Answer> {
	const result = await zodShapedValidator(SCHEMAS[input])["~standard"].validate(value);
	if ("issues" in result) return { input, message: JSON.stringify(result.issues, undefined, 2) };
	return { input, output: JSON.parse(JSON.stringify(result.value) ?? "null") };
}

describe("the server functions' refusals", () => {
	const cases = inputCases(200);
	// The agent forms' answers are a file of their own, to keep each under biome's size limit.
	const answers = [
		...recorded,
		...agentRecorded,
		...reviewRecorded,
		...triggerRecorded,
		...mcpRecorded,
		...trackRecorded,
		...providerRecorded,
		...envRecorded,
		...gitlabRecorded,
		...teamRecorded,
		...projectRecorded,
		...libraryRecorded,
		...setupRecorded,
		...runsRecorded,
		...registryRecorded,
		...rulesRecorded,
		...searchesRecorded,
		...chatRecorded,
		...runRowsRecorded,
		...webLibRecorded,
	] as Answer[];

	it("are recorded for every case the generator makes", () => {
		expect(answers.map((a) => a.input)).toEqual(cases.map((c) => c.input));
		expect(answers.filter((a) => a.message === undefined).length).toBeGreaterThan(550);
	});

	it("send what zod sent, word for word, and pass on what zod passed on", async () => {
		const differ: string[] = [];
		for (const [n, { input, value }] of cases.entries()) {
			const got = await answer(input, value);
			const want = answers[n] as Answer;
			const same =
				got.message === want.message &&
				JSON.stringify(got.output ?? null) === JSON.stringify(want.output ?? null);
			if (!same) differ.push(`${n} ${input}: ${JSON.stringify(value)?.slice(0, 120)}`);
		}
		expect(differ.slice(0, 20)).toEqual([]);
	});

	it("are thrown by zodParse with the message a ZodError had", () => {
		// zod built a ZodError's message from the same finished problems as the validator's answer,
		// JSON indented by two, so the recorded refusal is also what a thrown parse said.
		const differ = [];
		for (const [n, { input, value }] of cases.entries()) {
			const want = answers[n] as Answer;
			if (want.message === undefined) {
				expect(() => zodParse(SCHEMAS[input], value), `case ${n}`).not.toThrow();
				continue;
			}
			try {
				zodParse(SCHEMAS[input], value);
				differ.push({ n, input, thrown: null });
			} catch (error) {
				if (!(error instanceof ZodShapedError && error.message === want.message)) {
					differ.push({ n, input, thrown: String(error).slice(0, 200) });
				}
			}
		}
		expect(differ.slice(0, 20)).toEqual([]);
	});

	it("name the length of a value that is neither text nor a list as zod 4.6.7 did", async () => {
		const wrongType = {
			expected: "string",
			code: "invalid_type",
			path: [],
			message: "Invalid input: expected string, received object",
		};
		const empty = await answer("workspaceSlug", { length: 0 });
		expect(JSON.parse(empty.message ?? "")).toEqual([
			wrongType,
			{
				origin: "unknown",
				code: "too_small",
				minimum: 1,
				inclusive: true,
				path: [],
				message: "Too small: expected unknown to be >=1",
			},
		]);
		const long = await answer("invitationId", { length: 129 });
		expect(JSON.parse(long.message ?? "")).toEqual([
			wrongType,
			{
				origin: "unknown",
				code: "too_big",
				maximum: 128,
				inclusive: true,
				path: [],
				message: "Too big: expected unknown to be <=128",
			},
		]);
	});

	it("never send the input back", async () => {
		const secret = "kept-to-the-server";
		const got = await answer("memoryCreate", {
			slug: "",
			memory: { text: secret, kind: "nope" },
		});
		expect(got.message).toBeDefined();
		expect(got.message).not.toContain(secret);
	});
});
