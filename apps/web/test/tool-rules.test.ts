import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { callServerFn } from "./server-fn";

// Rules on MCP tool calls through the web surface: only owners and admins reach them on any
// path, and the audit log carries a rule's id and effect, never its conditions — a condition can
// say what a workspace considers sensitive, and members must not read it anywhere.

const origin = "https://agents.test";

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin);
});

afterAll(async () => {
	await agents?.dispose();
});

type Person = Awaited<ReturnType<typeof signUp>>;

function call(name: string, who: Person, data: Record<string, unknown>, method?: "GET") {
	return callServerFn(agents, origin, name, {
		data,
		cookie: who.headers.cookie,
		client: who.headers["cf-connecting-ip"],
		method,
	});
}

const RULE = {
	agentId: null,
	serverAssetId: null,
	toolName: null,
	effect: "refuse",
	conditions: [{ pointer: "/query", operator: "contains", value: "secret-words" }],
	message: "Ask an owner first.",
};

it("writes rules for owners and admins only, and audits them without their conditions", async () => {
	const owner = await signUp(agents, origin, "ada-tool-rules");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, "tool-rules");

	// The owner writes one, and reads the list back with the rule's liveness.
	const created = await call("createToolRule", owner, { slug: "tool-rules", rule: RULE });
	expect(created.failed, created.text).toBe(false);
	const listed = await call("listToolRules", owner, { slug: "tool-rules" }, "GET");
	expect(listed.failed, listed.text).toBe(false);
	expect(listed.text).toContain(RULE.message);
	expect(listed.text).toContain("inert");
	const registry = await agents.registry(workspaceId);
	const written = await registry.listToolRules();
	expect(written).toHaveLength(1);
	const id = written[0]?.id ?? "";

	// A member who is not an admin, and someone outside the workspace, reach none of it: not the
	// list, whose conditions are a sensitive surface, and not one write.
	const member = await signUp(agents, origin, "grace-tool-rules");
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, member.userId, Date.now())
		.run();
	const outsider = await signUp(agents, origin, "eve-tool-rules");
	for (const who of [member, outsider]) {
		for (const [name, data, method] of [
			["listToolRules", { slug: "tool-rules" }, "GET"],
			["createToolRule", { slug: "tool-rules", rule: RULE }, undefined],
			["editToolRule", { slug: "tool-rules", id, rule: RULE }, undefined],
			["deleteToolRule", { slug: "tool-rules", id }, undefined],
		] as const) {
			const refused = await call(name, who, data, method);
			expect(refused.failed, `${name}: ${refused.text}`).toBe(true);
			expect(refused.text).toContain("Only admins can do this");
		}
	}

	// The audit event names the rule and its effect, and nothing of what it checks.
	const { results } = await agents.db
		.prepare(
			"SELECT action, target_id, detail FROM audit_event WHERE organization_id = ? AND action LIKE 'toolRule.%' ORDER BY id",
		)
		.bind(workspaceId)
		.all();
	expect(results).toHaveLength(1);
	const row = results[0] as { action: string; target_id: string; detail: string };
	expect(row.action).toBe("toolRule.created");
	expect(row.target_id).toBe(id);
	expect(JSON.parse(row.detail)).toEqual({ effect: "refuse" });
	expect(row.detail).not.toContain("secret-words");
	expect(row.detail).not.toContain("query");

	// Edit and delete run for the owner, and each is audited the same way.
	const edited = await call("editToolRule", owner, {
		slug: "tool-rules",
		id,
		rule: { ...RULE, message: "Still ask an owner." },
	});
	expect(edited.failed, edited.text).toBe(false);
	const deleted = await call("deleteToolRule", owner, { slug: "tool-rules", id });
	expect(deleted.failed, deleted.text).toBe(false);
	const after = await agents.db
		.prepare(
			"SELECT COUNT(*) AS count FROM audit_event WHERE organization_id = ? AND action LIKE 'toolRule.%'",
		)
		.bind(workspaceId)
		.first<{ count: number }>();
	expect(after?.count).toBe(3);
});

it("saves a daily limit and lists it with what each agent has used today", async () => {
	const owner = await signUp(agents, origin, "ada-tool-limits");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, "tool-limits");
	const rule = { ...RULE, effect: "limit", limit: 3, conditions: [] };
	const created = await call("createToolRule", owner, { slug: "tool-limits", rule });
	expect(created.failed, created.text).toBe(false);

	const registry = await agents.registry(workspaceId);
	const [written] = await registry.listToolRules();
	expect(written).toMatchObject({ effect: "limit", limit: 3 });
	await registry.consumeToolLimits({
		runId: "run-1",
		spanId: "span-1",
		agentId: "coder",
		limits: [{ ruleId: written?.id ?? "", limit: 3 }],
	});
	const listed = await call("listToolRules", owner, { slug: "tool-limits" }, "GET");
	expect(listed.text).toContain("usedToday");

	const without = await call("createToolRule", owner, {
		slug: "tool-limits",
		rule: { ...rule, limit: null },
	});
	expect(without.failed).toBe(true);
	expect(without.text).toContain("calls a day");
});
