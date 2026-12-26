/**
 * What the registry might be handed as a Mail receiver's pin, a release pilot's scope and a Mail
 * delivery's body. What zod made of each (taken, with the value, or not) was recorded on the parent of the commit that added this file
 * (AGT-391) in mail-and-release.cases.json, in this order.
 */
const PIN = { workspaceId: "w_1", mailboxId: "mb-1", notBefore: 1_700_000_000_000 };
export const MAIL_PIN = PIN;
export const MAIL_NOW = Date.parse("2026-12-26T10:00:00.000Z");

export const PINS: readonly unknown[] = [
	undefined,
	PIN,
	{ ...PIN, notBefore: 0 },
	{ ...PIN, notBefore: -1 },
	{ ...PIN, notBefore: 1.5 },
	{ ...PIN, notBefore: 2 ** 53 },
	{ ...PIN, notBefore: "1" },
	{ ...PIN, workspaceId: "" },
	{ ...PIN, workspaceId: "w 1" },
	{ ...PIN, workspaceId: "x".repeat(64) },
	{ ...PIN, workspaceId: "x".repeat(65) },
	{ ...PIN, mailboxId: "m.1" },
	{ ...PIN, extra: 1 },
	{ workspaceId: "w", mailboxId: "m" },
	null,
	[],
	"pin",
];

const SCOPE = {
	workspaceId: "w-1",
	triggerId: "0f6d897e-1b2c-4d5e-8f90-123456789abc",
	repository: "gateweave-fixture/mmo-71",
	flowRevision: "rev.1:a_b-c",
};
export const SCOPES: readonly unknown[] = [
	SCOPE,
	{ ...SCOPE, workspaceId: "w.1" },
	{ ...SCOPE, workspaceId: "x".repeat(65) },
	{ ...SCOPE, triggerId: "0F6D897E-1B2C-4D5E-8F90-123456789ABC" },
	{ ...SCOPE, triggerId: "0f6d897e-1b2c-9d5e-8f90-123456789abc" },
	{ ...SCOPE, triggerId: "0f6d897e-1b2c-4d5e-cf90-123456789abc" },
	{ ...SCOPE, triggerId: "00000000-0000-0000-0000-000000000000" },
	{ ...SCOPE, triggerId: "not-a-uuid" },
	{ ...SCOPE, repository: "gateweave-fixture/other" },
	{ ...SCOPE, flowRevision: "" },
	{ ...SCOPE, flowRevision: "x".repeat(129) },
	{ ...SCOPE, flowRevision: "a b" },
	{ ...SCOPE, extra: true },
	{ workspaceId: "w-1" },
	null,
	"scope",
];

const ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const AT = "2026-12-26T09:30:00.000Z";
const body = (change: (event: Record<string, unknown>) => void = () => undefined): string => {
	const event: Record<string, unknown> = {
		type: "message.received",
		timestamp: AT,
		data: {
			workspace: { id: PIN.workspaceId },
			mailbox: { id: PIN.mailboxId },
			message: { id: ID, arrivedAt: AT },
		},
	};
	change(event);
	return JSON.stringify(event);
};
const data = (event: Record<string, unknown>) =>
	event.data as Record<string, Record<string, unknown>>;
const at = (value: unknown) => (event: Record<string, unknown>) => {
	event.timestamp = value;
	(data(event).message as Record<string, unknown>).arrivedAt = value;
};

export const BODIES: readonly string[] = [
	body(),
	body((e) => {
		e.type = "message.sent";
	}),
	body((e) => {
		(data(e).message as Record<string, unknown>).id = ID.toUpperCase();
	}),
	body((e) => {
		(data(e).message as Record<string, unknown>).id = "not-a-uuid";
	}),
	body((e) => {
		data(e).workspace = { id: "w 1" };
	}),
	body((e) => {
		data(e).mailbox = { id: "x".repeat(65) };
	}),
	body((e) => {
		data(e).workspace = { id: "other" };
	}),
	body(at("2026-12-26T09:30:00Z")),
	body(at("2026-12-26T09:30:00.0Z")),
	body(at("2026-12-26T09:30:00.0000Z")),
	body(at("2026-12-26T09:30:00.000+00:00")),
	body(at("2026-12-26 09:30:00.000Z")),
	body(at("2026-02-30T09:30:00.000Z")),
	body(at("2026-12-26T10:30:00.000Z")),
	body(at("2023-01-01T00:00:00.000Z")),
	body((e) => {
		e.timestamp = "2026-12-26T09:31:00.000Z";
	}),
	body((e) => {
		e.extra = { kept: "out" };
	}),
	body((e) => {
		delete e.data;
	}),
	"not json",
	"null",
	"[]",
];
