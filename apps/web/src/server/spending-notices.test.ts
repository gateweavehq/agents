import type { SQL } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { beforeEach, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => ({ send: vi.fn(async (_email: { to: string }) => {}) }));
const query = vi.hoisted(() => ({
	rows: [] as { email: string; workspace: string }[],
	where: [] as unknown[],
}));

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@gateweave/agents-registry", () => ({
	objectsIn: vi.fn(),
	RegistryDO: class {
		protected async sandboxBudgetPassed() {}
		protected async sandboxMinutesPassed() {}
		protected async modelKeyCapPassed() {}
	},
}));
vi.mock("@gateweave/agents-runtime", () => ({}));
vi.mock("agents", () => ({}));
vi.mock("./audit", () => ({}));
vi.mock("./auth", () => {
	const chain = {
		from: () => chain,
		innerJoin: () => chain,
		where: async (condition: unknown) => {
			query.where.push(condition);
			return query.rows;
		},
	};
	return { db: { selectDistinct: () => chain } };
});
vi.mock("./db", async () => ({ schema: await import("./db/schema") }));
vi.mock("./demo/fill", () => ({}));
vi.mock("./demo/mode", () => ({ demoEnabled: () => false }));
vi.mock("./email", () => ({ mailer: mail }));
vi.mock("./job-health", () => ({}));
vi.mock("./runs-page", () => ({}));

import { RegistryDO } from "./registry-do";

interface Hooks {
	sandboxBudgetPassed(passed: object): Promise<void>;
	sandboxMinutesPassed(passed: object): Promise<void>;
	modelKeyCapPassed(passed: object): Promise<void>;
}

function registry(env: Record<string, string> = {}): Hooks {
	const kv = new Map<string, unknown>();
	return Object.assign(Object.create(RegistryDO.prototype), {
		env: { BETTER_AUTH_URL: "https://agents.test", ...env },
		ctx: {
			id: { name: "workspace" },
			storage: {
				kv: {
					get: (key: string) => kv.get(key),
					put: (key: string, value: unknown) => kv.set(key, value),
				},
			},
		},
	});
}

const budget = { share: 80, spent: 8, budget: 10, month: "2026-12" };
const minutes = { share: 80, minutes: 16, cap: 20, month: "2026-12", resetsOn: "2027-01-01" };
const cap = { kind: "day", period: "2026-12-15", share: 80, spent: 8, cap: 10, resetsOn: "x" };

beforeEach(() => {
	mail.send.mockClear();
	query.rows = [];
	query.where = [];
});

it("gives the budget alert back while there is no address, and drops a warning gone old", async () => {
	await expect(registry().sandboxBudgetPassed(budget)).rejects.toThrow("nowhere to send");
	const told = registry({ SANDBOX_ALERT_EMAIL: "ops@example.com" });
	await told.sandboxBudgetPassed({ ...budget, spent: 10 });
	expect(mail.send).not.toHaveBeenCalled();
	await told.sandboxBudgetPassed(budget);
	expect(mail.send).toHaveBeenCalledTimes(1);
});

it("mails spending alerts to confirmed addresses only, and gives them back without one", async () => {
	const hooks = registry();
	await expect(hooks.sandboxMinutesPassed(minutes)).rejects.toThrow("confirmed address");
	await expect(hooks.modelKeyCapPassed(cap)).rejects.toThrow("confirmed address");
	const dialect = new SQLiteSyncDialect();
	expect(query.where).toHaveLength(2);
	for (const condition of query.where) {
		expect(dialect.sqlToQuery(condition as SQL).sql).toContain('"email_verified" = ?');
	}
});
