import { describe, expect, it } from "vitest";
import { type AuditedPath, auditRecordOf } from "./audit";
import recorded from "./audit-records.cases.json" with { type: "json" };
import { AUDIT_CASES } from "./audit-records.corpus";

/** The value with each object's keys named, in order, and left-out values marked. */
const deep = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(deep)
		: value && typeof value === "object"
			? {
					keys: Object.keys(value),
					...Object.fromEntries(Object.entries(value).map(([k, x]) => [k, deep(x)])),
				}
			: value === undefined
				? "(undefined)"
				: value;

describe("the audit log's events for Better Auth's changes", () => {
	it("are the events zod's reading made, and none where it made none", () => {
		const got = AUDIT_CASES.map(({ path, answer, body, replaced }) => ({
			path,
			made: deep(auditRecordOf(path as AuditedPath, answer, { body, replaced })),
		}));
		expect(got).toEqual(recorded);
	});
});
