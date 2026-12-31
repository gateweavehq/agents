import * as v from "valibot";
import {
	array,
	boolean,
	gtValue,
	integer,
	maxLength,
	maxValue,
	minLength,
	minValue,
	pipe,
	strictObject,
	string,
} from "./schema";

/** What `open_pull_request` found about edits to the files that decide the branch's own checks. */
export const PULL_REQUEST_ORACLES = ["clean", "edits", "unverified"] as const;
export type PullRequestOracle = (typeof PULL_REQUEST_ORACLES)[number];

/** A check an admin designates: the name of a check run and the GitHub App that makes it. */
export const designatedCheck = strictObject({
	appId: pipe(integer(), gtValue(0), maxValue(Number.MAX_SAFE_INTEGER)),
	name: pipe(string(), minLength(1), maxLength(200)),
});
export type DesignatedCheck = v.InferOutput<typeof designatedCheck>;

/**
 * An admin's standing opt-in to continue a repository's agent pull requests after a failed check.
 * Off unless enabled, and an enabled one names at least the check that counts.
 */
export const checkContinuationSettings = pipe(
	strictObject({
		enabled: boolean(),
		checks: pipe(array(designatedCheck), maxLength(20)),
		maxTurnsPerPr: v.optional(pipe(integer(), minValue(1), maxValue(5)), 3),
	}),
	v.check((settings) => !settings.enabled || settings.checks.length > 0, "Name at least one check"),
);
export type CheckContinuationSettings = v.InferOutput<typeof checkContinuationSettings>;
