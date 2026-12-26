/**
 * The objects the registry's Durable Object reads: what it keeps about a pull request between
 * alarms, a trigger delivery's headers and body, and a task from outside. Each was a zod object;
 * these read them as zod did, word for word (AGT-391), and registry-do-checks.cases.json holds
 * what zod said.
 */
import {
	APPLICATION_STATES,
	OUTSIDE_TASK_TEXT_MAX,
	registryRowId,
	TRIGGER_LIMITS,
} from "@gateweave/agents-model";
import {
	check,
	instance,
	matching,
	maxLength,
	minLength,
	object,
	picklist,
	pipe,
	string,
	union,
	uuid,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { evidencePullNumber, positiveWhole, wholeNumber } from "./inline-checks";

const named = pipe(string(), minLength(1));
const optionalNamed = v.optional(named);
const optionalMoment = v.optional(positiveWhole);

/** How long a merged pull request's evidence is kept, and when it was swept. */
export const evidenceRetention = object({
	repository: named,
	number: evidencePullNumber,
	expiresAt: positiveWhole,
	sweptAt: optionalMoment,
});
export type EvidenceRetention = v.InferOutput<typeof evidenceRetention>;

/** The last state the provider gave for a pull request, and when. */
export const pullRequestLifecycle = object({
	repository: named,
	number: evidencePullNumber,
	state: picklist(APPLICATION_STATES),
	observedAt: positiveWhole,
	observationVersion: optionalMoment,
});
export type PullRequestLifecycle = v.InferOutput<typeof pullRequestLifecycle>;

/** The local version of the newest read of a pull request, and where it came from. */
export const pullRequestObservation = object({
	repository: named,
	number: evidencePullNumber,
	version: positiveWhole,
	installationId: optionalNamed,
	externalId: optionalNamed,
	connection: optionalNamed,
	lifetime: v.optional(string()),
});
export type PullRequestObservation = v.InferOutput<typeof pullRequestObservation>;

/** A pull request whose state is read again later, and how often it was tried. */
export const pullRequestReconciliation = object({
	installationId: named,
	externalId: named,
	number: evidencePullNumber,
	attempts: wholeNumber,
	nextAt: positiveWhole,
	version: uuid(),
	connection: optionalNamed,
	lifetime: v.optional(string()),
	observationVersion: optionalMoment,
	suspendedAt: optionalMoment,
});
export type PullRequestReconciliation = v.InferOutput<typeof pullRequestReconciliation>;

/** A trigger delivery's id, time and signature headers. */
export const triggerHeaders = object({
	id: pipe(string(), minLength(1), maxLength(256), matching(/^[\x21-\x7e]+$/)),
	timestamp: pipe(string(), minLength(1), maxLength(20)),
	signature: pipe(string(), minLength(1), maxLength(2000)),
});

/** zod's `z.instanceof(Uint8Array)` with a refine on its size. */
const bytes = pipe(
	instance<Uint8Array>(Uint8Array),
	check((value: Uint8Array) => value.byteLength <= TRIGGER_LIMITS.bodyBytes, "Invalid input"),
);

/** A delivery to a trigger, as the app's gateway hands it on. */
export const triggerDelivery = object({
	triggerId: registryRowId,
	headers: triggerHeaders,
	body: union([pipe(string(), maxLength(TRIGGER_LIMITS.bodyBytes)), bytes]),
});

/** A task an agent is asked from outside the workspace. */
export const outsideTask = object({
	agent: pipe(string(), minLength(1), maxLength(200)),
	requestId: pipe(string(), minLength(1), maxLength(64)),
	askedBy: registryRowId,
	askedVia: v.nullable(pipe(string(), maxLength(200))),
	task: pipe(string(), minLength(1), maxLength(OUTSIDE_TASK_TEXT_MAX)),
});
