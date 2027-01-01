import {
	TOOL_RULE_CAPS,
	TOOL_RULE_OPERATORS,
	type ToolRuleCondition,
	type ToolRuleEffect,
	type ToolRuleOperator,
} from "@gateweave/agents-model";
import { type FormEvent, useState } from "react";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Textarea } from "#/components/ui/textarea";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { SELECT_CLASS } from "#/lib/select-class";

function message(error: unknown) {
	return error instanceof Error ? error.message : "Something went wrong";
}

/** The input the dialog produces; the registry's own validation says the same in other words. */
export interface ToolRuleFormInput {
	agentId: string | null;
	serverAssetId: string | null;
	toolName: string | null;
	effect: ToolRuleEffect;
	/** The calls a day a limit rule lets each agent make; null for the others. */
	limit?: number | null;
	conditions: ToolRuleCondition[];
	message: string;
}

/** A rule as the page lists it: what the registry carries, plus whether it can still fire. */
export interface ToolRuleItem extends ToolRuleFormInput {
	id: string;
	inert: boolean;
	/** For a limit rule, what each agent has used of it today (UTC). */
	usedToday?: { agentId: string; used: number }[];
}

interface ScopeChoice {
	id: string;
	name: string;
}

const EFFECT_STYLE: Record<ToolRuleEffect, string> = {
	refuse: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
	allow: "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200",
	limit: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
};

/** A limit rule's number and how much of it each agent has used today. */
function limitText(rule: ToolRuleItem, agents: ScopeChoice[]): string {
	const used = (rule.usedToday ?? []).map(
		({ agentId, used }) =>
			`${agents.find((agent) => agent.id === agentId)?.name ?? "a removed agent"} ${used} of ${rule.limit}`,
	);
	return `${rule.limit} a day for each agent · today (UTC): ${used.join(", ") || "none used"}`;
}

const VALUED_OPERATORS: readonly ToolRuleOperator[] = [
	"equals",
	"not_equals",
	"contains",
	"not_contains",
	"prefix",
	"not_prefix",
];

function valued(operator: ToolRuleOperator): boolean {
	return (VALUED_OPERATORS as readonly string[]).includes(operator);
}

/** The scope in words: "every agent", the agent's name, and the same for the server and tool. */
function scopeText(rule: ToolRuleFormInput, agents: ScopeChoice[], servers: ScopeChoice[]) {
	const agent = rule.agentId
		? (agents.find((agent) => agent.id === rule.agentId)?.name ?? "a removed agent")
		: "every agent";
	const server = rule.serverAssetId
		? (servers.find((server) => server.id === rule.serverAssetId)?.name ?? "a removed server")
		: "every server";
	const tool = rule.toolName ? `the tool ${rule.toolName}` : "every tool";
	return `${agent} · ${server} · ${tool}`;
}

/** A rule as its buttons name it: what it does, and where. */
const ruleText = (rule: ToolRuleItem, agents: ScopeChoice[], servers: ScopeChoice[]) =>
	`${rule.effect}, ${scopeText(rule, agents, servers)}`;

/**
 * The workspace's rules on MCP tool calls, listed with their liveness. Owners and admins write
 * them here; everyone else's surfaces carry nothing of them, since a rule's conditions can say
 * what a workspace considers sensitive.
 */
export function ToolRules({
	rules,
	agents,
	servers,
	onCreate,
	onEdit,
	onDelete,
}: {
	rules: ToolRuleItem[];
	agents: ScopeChoice[];
	servers: ScopeChoice[];
	onCreate: (input: ToolRuleFormInput) => Promise<void>;
	onEdit: (id: string, input: ToolRuleFormInput) => Promise<void>;
	onDelete: (id: string) => Promise<void>;
}) {
	const [editing, setEditing] = useState<ToolRuleItem | "new" | null>(null);
	const [pendingId, setPendingId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<ToolRuleItem | null>(null);
	const allows = rules.filter((rule) => rule.effect === "allow").length;
	const firstAllow = allows === 0;

	return (
		<section aria-label="Rules on tool calls" className="space-y-3 rounded-lg border p-4">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="space-y-1">
					<h2 className="text-base font-medium">Rules on tool calls</h2>
					<p className="max-w-2xl text-sm text-muted-foreground">
						Refuse or allow what a tool call carries, or limit how many calls each agent makes in a
						day, checked in the Worker before the tool runs. A day is a UTC day: counts start again
						at midnight UTC. A call that is refused is not counted; one that runs and fails is. This
						is a guardrail, not a security boundary: conditions match the arguments as the agent
						wrote them, and a <span className="font-mono text-xs">prefix</span> condition is a plain
						string prefix — <span className="font-mono text-xs">https://a.com</span> also matches{" "}
						<span className="font-mono text-xs">https://a.com.evil.net</span>. Matching is exact and
						case-sensitive, with no Unicode normalisation: differing case, accents or invisible
						characters do not match. Tool names are the server's own raw names, and a server that is
						not in the library can only be matched by a rule on every server. At most{" "}
						{TOOL_RULE_CAPS.rulesPerWorkspace} rules, each with {TOOL_RULE_CAPS.conditionsPerRule}{" "}
						conditions.
					</p>
				</div>
				<Button size="sm" variant="outline" onClick={() => setEditing("new")}>
					New rule
				</Button>
			</div>
			{rules.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					No rules yet. Every tool call an agent makes runs while there are none.
				</p>
			) : (
				<ul className="divide-y">
					{rules.map((rule) => (
						<li key={rule.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
							<span
								className={`rounded px-1.5 py-0.5 text-xs font-medium ${EFFECT_STYLE[rule.effect]}`}
							>
								{rule.effect}
							</span>
							<span className="min-w-0 flex-1">
								<span className={rule.inert ? "line-through opacity-60" : undefined}>
									{scopeText(rule, agents, servers)}
								</span>
								{rule.effect === "limit" && (
									<span className="text-muted-foreground"> · {limitText(rule, agents)}</span>
								)}
								{rule.conditions.length > 0 && (
									<span className="text-muted-foreground">
										{" "}
										· {rule.conditions.length}{" "}
										{rule.conditions.length === 1 ? "condition" : "conditions"}
									</span>
								)}
								{rule.inert && (
									<span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
										inert — what it names is gone, so it can never fire again
									</span>
								)}
							</span>
							<Button
								size="sm"
								variant="ghost"
								aria-label={`Edit: ${ruleText(rule, agents, servers)}`}
								onClick={() => setEditing(rule)}
							>
								Edit
							</Button>
							<Button
								size="sm"
								variant="ghost"
								aria-label={`Delete: ${ruleText(rule, agents, servers)}`}
								disabled={pendingId === rule.id}
								onClick={() => setDeleting(rule)}
							>
								Delete
							</Button>
						</li>
					))}
				</ul>
			)}
			{deleting && (
				<ConfirmDialog
					title="Delete this rule?"
					confirmLabel="Delete"
					onConfirm={async () => {
						setPendingId(deleting.id);
						try {
							await onDelete(deleting.id);
						} finally {
							setPendingId(null);
						}
					}}
					onClose={() => setDeleting(null)}
				>
					{deleteWords(deleting, rules)}
				</ConfirmDialog>
			)}
			{editing && (
				<ToolRuleDialog
					rule={editing === "new" ? undefined : editing}
					agents={agents}
					servers={servers}
					firstAllow={firstAllow && (editing === "new" || editing.effect !== "allow")}
					onSave={async (input) => {
						if (editing === "new") await onCreate(input);
						else await onEdit(editing.id, input);
					}}
					onClose={() => setEditing(null)}
				/>
			)}
		</section>
	);
}

interface ConditionRow {
	pointer: string;
	operator: ToolRuleOperator;
	/** The compared value as JSON text; ignored for exists and not_exists. */
	value: string;
}

function rowsOf(conditions: ToolRuleCondition[]): ConditionRow[] {
	return conditions.map((condition) => ({
		pointer: condition.pointer,
		operator: condition.operator,
		value: condition.value === undefined ? "" : JSON.stringify(condition.value),
	}));
}

/**
 * Writes one rule. The closed-world warning shows before the workspace's first allow rule saves:
 * from then on, a call that no allow rule's conditions accept is refused with the oldest one's
 * message, so an allowlist is only as complete as its rules.
 */
function ToolRuleDialog({
	rule,
	agents,
	servers,
	firstAllow,
	onSave,
	onClose,
}: {
	rule?: ToolRuleItem;
	agents: ScopeChoice[];
	servers: ScopeChoice[];
	firstAllow: boolean;
	onSave: (input: ToolRuleFormInput) => Promise<void>;
	onClose: () => void;
}) {
	const [effect, setEffect] = useState<ToolRuleEffect>(rule?.effect ?? "refuse");
	const [limit, setLimit] = useState(rule?.limit?.toString() ?? "");
	const [agentId, setAgentId] = useState(rule?.agentId ?? "");
	const [serverAssetId, setServerAssetId] = useState(rule?.serverAssetId ?? "");
	const [toolName, setToolName] = useState(rule?.toolName ?? "");
	const [ruleMessage, setRuleMessage] = useState(rule?.message ?? "");
	const [rows, setRows] = useState<ConditionRow[]>(rule ? rowsOf(rule.conditions) : []);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	function setRow(index: number, patch: Partial<ConditionRow>) {
		setRows((rows) => rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
	}

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		const conditions: ToolRuleCondition[] = [];
		for (const [index, row] of rows.entries()) {
			const pointer = row.pointer.trim();
			if (pointer !== "" && !pointer.startsWith("/")) {
				setError(`Condition ${index + 1}: a pointer is a JSON Pointer — it starts with /.`);
				return;
			}
			if (!valued(row.operator)) {
				conditions.push({ pointer, operator: row.operator });
				continue;
			}
			const text = row.value.trim();
			if (text === "") {
				setError(`Condition ${index + 1}: ${row.operator} needs a value, written as JSON.`);
				return;
			}
			try {
				conditions.push({ pointer, operator: row.operator, value: JSON.parse(text) });
			} catch {
				setError(`Condition ${index + 1}: the value is not JSON.`);
				return;
			}
		}
		setPending(true);
		setError(null);
		try {
			await onSave({
				agentId: agentId === "" ? null : agentId,
				serverAssetId: serverAssetId === "" ? null : serverAssetId,
				toolName: toolName.trim() === "" ? null : toolName.trim(),
				effect,
				limit: effect === "limit" ? Number(limit) : null,
				conditions,
				message: ruleMessage,
			});
			onClose();
		} catch (failure) {
			setError(message(failure));
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
			<DialogContent className="max-w-xl">
				<form onSubmit={onSubmit} className="space-y-4">
					<DialogHeader>
						<DialogTitle>{rule ? "Edit rule" : "New rule"}</DialogTitle>
						<DialogDescription>
							What a call may carry before the tool runs. A refuse rule that holds stops the call
							with your message; an allow rule makes its scope an allowlist; a limit rule lets each
							agent make so many calls a day, until midnight UTC, and then answers with your
							message.
						</DialogDescription>
					</DialogHeader>

					<div className="grid grid-cols-2 gap-3">
						<div className="space-y-2">
							<Label htmlFor="rule-effect">Effect</Label>
							<select
								id="rule-effect"
								value={effect}
								onChange={(event) => setEffect(event.target.value as ToolRuleEffect)}
								className={SELECT_CLASS}
							>
								<option value="refuse">Refuse</option>
								<option value="allow">Allow</option>
								<option value="limit">Limit per day</option>
							</select>
						</div>
						<div className="space-y-2">
							<Label htmlFor="rule-tool">Tool, by its raw name</Label>
							<Input
								id="rule-tool"
								value={toolName}
								onChange={(event) => setToolName(event.target.value)}
								placeholder="every tool"
								spellCheck={false}
							/>
						</div>
						<div className="space-y-2">
							<Label htmlFor="rule-agent">Agent</Label>
							<select
								id="rule-agent"
								value={agentId}
								onChange={(event) => setAgentId(event.target.value)}
								className={SELECT_CLASS}
							>
								<option value="">Every agent</option>
								{agents.map((agent) => (
									<option key={agent.id} value={agent.id}>
										{agent.name}
									</option>
								))}
							</select>
						</div>
						<div className="space-y-2">
							<Label htmlFor="rule-server">Server</Label>
							<select
								id="rule-server"
								value={serverAssetId}
								onChange={(event) => setServerAssetId(event.target.value)}
								className={SELECT_CLASS}
							>
								<option value="">Every server</option>
								{servers.map((server) => (
									<option key={server.id} value={server.id}>
										{server.name}
									</option>
								))}
							</select>
						</div>
					</div>

					{effect === "limit" && (
						<div className="space-y-2">
							<Label htmlFor="rule-limit">Calls a day, for each agent</Label>
							<Input
								id="rule-limit"
								type="number"
								min={1}
								max={TOOL_RULE_CAPS.limitPerDay}
								step={1}
								value={limit}
								onChange={(event) => setLimit(event.target.value)}
								required
							/>
							<p className="text-xs text-muted-foreground">
								Counts start again at midnight UTC. Editing the rule keeps today's count.
							</p>
						</div>
					)}

					<div className="space-y-2">
						<div className="flex items-center justify-between">
							<Label>Conditions · all must hold</Label>
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={rows.length >= TOOL_RULE_CAPS.conditionsPerRule}
								onClick={() => setRows([...rows, { pointer: "", operator: "equals", value: "" }])}
							>
								Add condition
							</Button>
						</div>
						{rows.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								No conditions: the rule decides every call in its scope.
							</p>
						) : (
							<ul className="space-y-2">
								{rows.map((row, index) => (
									// Rows have no identity of their own; the index is the row.
									// biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place
									<li key={index} className="flex items-center gap-2">
										<Input
											value={row.pointer}
											onChange={(event) => setRow(index, { pointer: event.target.value })}
											placeholder="/url"
											spellCheck={false}
											className="font-mono"
											aria-label={`Condition ${index + 1} pointer`}
										/>
										<select
											value={row.operator}
											onChange={(event) =>
												setRow(index, { operator: event.target.value as ToolRuleOperator })
											}
											className={SELECT_CLASS}
											aria-label={`Condition ${index + 1} operator`}
										>
											{TOOL_RULE_OPERATORS.map((operator) => (
												<option key={operator} value={operator}>
													{operator}
												</option>
											))}
										</select>
										{valued(row.operator) ? (
											<Input
												value={row.value}
												onChange={(event) => setRow(index, { value: event.target.value })}
												placeholder='"https://"'
												spellCheck={false}
												className="font-mono"
												aria-label={`Condition ${index + 1} value as JSON`}
											/>
										) : (
											<span className="w-full text-xs text-muted-foreground">no value</span>
										)}
										<Button
											type="button"
											size="sm"
											variant="ghost"
											aria-label={`Remove condition ${index + 1}`}
											onClick={() => setRows(rows.filter((_, at) => at !== index))}
										>
											Remove
										</Button>
									</li>
								))}
							</ul>
						)}
						<p className="text-xs text-muted-foreground">
							A pointer is a JSON Pointer into the arguments, such as{" "}
							<span className="font-mono">/url</span> or{" "}
							<span className="font-mono">/items/0/id</span>; values are JSON, so text is quoted.
						</p>
					</div>

					<div className="space-y-2">
						<Label htmlFor="rule-message">Message the model reads when the rule decides</Label>
						<Textarea
							id="rule-message"
							value={ruleMessage}
							onChange={(event) => setRuleMessage(event.target.value)}
							maxLength={TOOL_RULE_CAPS.messageChars}
							rows={2}
							placeholder="Do not open pull requests against the production repository."
							required
						/>
					</div>

					{effect === "allow" && firstAllow && (
						<p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
							This is the workspace's first allow rule. From the moment it saves, a call in its
							scope that no allow rule's conditions accept is refused — an allowlist is only as
							complete as its rules. Refuse rules still win over every allow.
						</p>
					)}

					{error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose} disabled={pending}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending}>
							{rule ? "Save" : "Create"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** What deleting a rule ends, said before it is deleted; it cannot be taken back. */
export function deleteWords(
	rule: { id: string; effect: ToolRuleEffect },
	rules: readonly { id: string; effect: ToolRuleEffect }[],
): string {
	if (rule.effect === "refuse") return "The calls it refuses will run again.";
	if (rule.effect === "limit")
		return "Its daily limit ends: the calls it counts will run without one.";
	const otherAllows = rules.filter(
		(other) => other.effect === "allow" && other.id !== rule.id,
	).length;
	return otherAllows === 0
		? "It is the last allow rule, so the allow list ends: every tool call runs unless a refuse or limit rule stops it."
		: "The calls only it allows will be refused, as the other allow rules still keep the allow list.";
}
