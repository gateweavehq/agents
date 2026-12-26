/**
 * The plain values the registry's methods take beside their objects: who set something, a count,
 * a flag, a digest, a short text. Each was an inline zod schema; these read them as zod did, word
 * for word (AGT-391), and inline-checks.cases.json holds what zod said.
 */
import { APPLICATION_STATES, REPOSITORY_PROVIDERS } from "@gateweave/agents-model";
import {
	boolean,
	gtValue,
	integer,
	length,
	link,
	matching,
	maxLength,
	maxValue,
	minLength,
	minValue,
	picklist,
	pipe,
	record,
	string,
	uuid,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";

/** Who set a value, as the app names them: trimmed, 1 to 200 characters. */
export const setterName = pipe(string(), v.trim(), minLength(1), maxLength(200));

/** A text of 1 to `most` characters, as it came. */
export const textUpTo = (most: number) => pipe(string(), minLength(1), maxLength(most));

/** Headers as an opened secret holds them. */
export const headerMap = record(string(), string());

/** A count or a revision: a whole number from 0. */
export const wholeNumber = pipe(integer(), minValue(0));

/** A version: a whole number from 1. */
export const positiveWhole = pipe(integer(), gtValue(0));

export const flag = boolean();

/** A SHA-256 digest as text: exactly 64 characters. */
export const digestText = pipe(string(), length(64));

/** A setup's page, when it has one: a link of any protocol, up to 2,000 characters. */
export const setupLink = v.optional(pipe(string(), link(), maxLength(2000)));

/** The commit a pull request's evidence is about. */
export const evidenceHead = pipe(string(), matching(/^[0-9a-f]{40}$/));

/** A reviewed commit: SHA-1 or SHA-256, in lower case. */
export const reviewedCommit = pipe(string(), matching(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/));

/** A pull request's number. */
export const evidencePullNumber = pipe(integer(), gtValue(0), maxValue(Number.MAX_SAFE_INTEGER));

/** A version when one is given. */
export const optionalVersion = v.optional(positiveWhole);

/** A text of at most `most` characters, empty included. */
export const textAtMost = (most: number) => pipe(string(), maxLength(most));

/** A request's id, as the app makes one. */
export const requestId = uuid();

export const applicationState = picklist(APPLICATION_STATES);

export const repositoryProvider = picklist(REPOSITORY_PROVIDERS);
