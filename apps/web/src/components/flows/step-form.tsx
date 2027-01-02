import { FLOW_LIMITS } from "@gateweave/agents-model";
import { Plus, Trash2 } from "lucide-react";
import { type ReactNode, useId, useRef } from "react";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Textarea } from "#/components/ui/textarea";
import {
	CONDITION_TESTS,
	type DraftStep,
	type FlowChoices,
	type FlowProblems,
	type FlowValue,
	SPAN_SECONDS,
	type SpanUnit,
	spanOf,
} from "#/lib/flow-form";
import { SELECT_CLASS } from "#/lib/select-class";
import { cn } from "#/lib/utils";

type StepOf<K extends DraftStep["kind"]> = Extract<DraftStep, { kind: K }>;
type Header = NonNullable<StepOf<"http">["headers"]>[number];

/** What a field needs to be tied to its problem and its help for a screen reader. */
interface FieldProps {
	id: string;
	"aria-invalid": boolean | undefined;
	"aria-describedby": string | undefined;
}

/** A labelled field with its problem right under it. */
export function Field({
	label,
	problem,
	hint,
	className,
	children,
}: {
	label: string;
	problem?: string;
	hint?: ReactNode;
	className?: string;
	children: (field: FieldProps) => ReactNode;
}) {
	const id = useId();
	const described = [problem && `${id}-problem`, hint && `${id}-hint`].filter(Boolean).join(" ");
	return (
		<div className={cn("flex min-w-0 flex-col gap-2", className)}>
			<Label htmlFor={id}>{label}</Label>
			{children({
				id,
				"aria-invalid": problem ? true : undefined,
				"aria-describedby": described || undefined,
			})}
			{problem && (
				<p id={`${id}-problem`} className="text-xs break-words text-destructive">
					{problem}
				</p>
			)}
			{hint && (
				<div id={`${id}-hint`} className="text-xs text-muted-foreground">
					{hint}
				</div>
			)}
		</div>
	);
}

/** A text that can take in values from before it, put where the cursor is. */
function FilledText({
	label,
	problem,
	value,
	values,
	onChange,
	rows = 4,
	single = false,
	maxLength,
	placeholder,
}: {
	label: string;
	problem?: string;
	value: string;
	values: FlowValue[];
	onChange: (value: string) => void;
	rows?: number;
	single?: boolean;
	maxLength: number;
	placeholder?: string;
}) {
	const box = useRef<HTMLInputElement & HTMLTextAreaElement>(null);

	function insert(path: string) {
		const at = box.current?.selectionStart ?? value.length;
		const to = box.current?.selectionEnd ?? at;
		onChange(`${value.slice(0, at)}{{${path}}}${value.slice(to)}`);
	}

	return (
		<Field label={label} problem={problem}>
			{(field) => {
				const shared = {
					...field,
					ref: box,
					value,
					maxLength,
					placeholder,
					onChange: (event: { target: { value: string } }) => onChange(event.target.value),
				};
				return (
					<>
						{single ? <Input {...shared} /> : <Textarea {...shared} rows={rows} />}
						<select
							aria-label={`Add a value to: ${label}`}
							className={cn(
								SELECT_CLASS,
								"h-8 w-auto max-w-full self-start text-muted-foreground md:text-xs",
							)}
							value=""
							onChange={(event) => insert(event.target.value)}
						>
							<option value="">Add a value…</option>
							{values.map(({ path, label: words }) => (
								<option key={path} value={path}>
									{words}
								</option>
							))}
						</select>
					</>
				);
			}}
		</Field>
	);
}

function Choice({
	label,
	problem,
	value,
	options,
	none,
	empty,
	onChange,
}: {
	label: string;
	problem?: string;
	value: string;
	options: { id: string; name: string }[];
	none: string;
	/** What to do when there is nothing to choose. */
	empty: string;
	onChange: (value: string) => void;
}) {
	const gone = value !== "" && !options.some(({ id }) => id === value);
	return (
		<Field label={label} problem={problem} hint={options.length === 0 ? empty : undefined}>
			{(field) => (
				<select
					{...field}
					className={SELECT_CLASS}
					value={value}
					onChange={(event) => onChange(event.target.value)}
				>
					<option value="">{none}</option>
					{gone && <option value={value}>One that was removed</option>}
					{options.map(({ id, name }) => (
						<option key={id} value={id}>
							{name}
						</option>
					))}
				</select>
			)}
		</Field>
	);
}

/** A time as a number and a unit. */
function Span({
	label,
	problem,
	seconds,
	onChange,
}: {
	label: string;
	problem?: string;
	seconds: number;
	onChange: (seconds: number) => void;
}) {
	// An emptied number stays empty rather than becoming another one while it is typed.
	const known = Number.isFinite(seconds) && seconds > 0;
	const { count, unit } = known ? spanOf(seconds) : { count: Number.NaN, unit: "hour" as const };
	return (
		<Field label={label} problem={problem}>
			{(field) => (
				<div className="flex gap-2">
					<Input
						{...field}
						type="number"
						inputMode="numeric"
						min={1}
						className="w-24"
						value={known ? count : ""}
						onChange={(event) => onChange(event.target.valueAsNumber * SPAN_SECONDS[unit])}
					/>
					<select
						aria-label={`${label}: unit`}
						className={cn(SELECT_CLASS, "w-auto")}
						value={unit}
						onChange={(event) =>
							onChange((known ? count : 1) * SPAN_SECONDS[event.target.value as SpanUnit])
						}
					>
						{Object.keys(SPAN_SECONDS).map((each) => (
							<option key={each} value={each}>
								{each}s
							</option>
						))}
					</select>
				</div>
			)}
		</Field>
	);
}

/** The short form of one step. */
export function StepForm({
	step,
	problems,
	values,
	choices,
	onChange,
}: {
	step: DraftStep;
	problems: FlowProblems;
	values: FlowValue[];
	choices: FlowChoices;
	onChange: (step: DraftStep) => void;
}) {
	return (
		<div className="space-y-4">
			<Field label="Name" problem={problems.get("name")}>
				{(field) => (
					<Input
						{...field}
						value={step.name ?? ""}
						maxLength={FLOW_LIMITS.name}
						placeholder="What this step is for"
						onChange={(event) => onChange({ ...step, name: event.target.value })}
					/>
				)}
			</Field>
			<Fields
				step={step}
				problems={problems}
				values={values}
				choices={choices}
				onChange={onChange}
			/>
		</div>
	);
}

function Fields({
	step,
	problems,
	values,
	choices,
	onChange,
}: Parameters<typeof StepForm>[0]): ReactNode {
	const server = (serverId: string, set: (serverId: string) => void) => (
		<Choice
			label="Gateweave Track server"
			problem={problems.get("serverId")}
			value={serverId}
			options={choices.servers}
			none="Choose a server"
			empty="Add Gateweave Track on the MCP servers page first."
			onChange={set}
		/>
	);
	switch (step.kind) {
		case "agent":
			return (
				<>
					<Choice
						label="Agent"
						problem={problems.get("agentId")}
						value={step.agentId}
						options={choices.agents}
						none="Choose an agent"
						empty="Define an agent on the Agents page first."
						onChange={(agentId) => onChange({ ...step, agentId })}
					/>
					<FilledText
						label="What the agent is asked"
						problem={problems.get("prompt")}
						value={step.prompt}
						values={values}
						rows={6}
						maxLength={FLOW_LIMITS.text}
						onChange={(prompt) => onChange({ ...step, prompt })}
					/>
				</>
			);
		case "approval":
			return (
				<>
					<FilledText
						label="What to ask"
						problem={problems.get("message")}
						value={step.message}
						values={values}
						maxLength={FLOW_LIMITS.text}
						onChange={(message) => onChange({ ...step, message })}
					/>
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<Field label="Who may answer">
							{(field) => (
								<select
									{...field}
									className={SELECT_CLASS}
									value={step.approver}
									onChange={(event) =>
										onChange({ ...step, approver: event.target.value as "admin" | "member" })
									}
								>
									<option value="admin">Owners and admins</option>
									<option value="member">Any member</option>
								</select>
							)}
						</Field>
						<Span
							label="Time to answer"
							problem={problems.get("expiresSeconds")}
							seconds={step.expiresSeconds ?? Number.NaN}
							onChange={(expiresSeconds) => onChange({ ...step, expiresSeconds })}
						/>
					</div>
				</>
			);
		case "create_issue":
			return (
				<>
					{server(step.serverId, (serverId) => onChange({ ...step, serverId }))}
					<Field
						label="Team"
						problem={problems.get("team")}
						hint="The team's key in Track, as its issues begin: WEB for WEB-12."
					>
						{(field) => (
							<Input
								{...field}
								className="w-40"
								value={step.team}
								maxLength={100}
								spellCheck={false}
								autoComplete="off"
								onChange={(event) => onChange({ ...step, team: event.target.value })}
							/>
						)}
					</Field>
					<FilledText
						single
						label="Title"
						problem={problems.get("title")}
						value={step.title}
						values={values}
						maxLength={500}
						onChange={(title) => onChange({ ...step, title })}
					/>
					<FilledText
						label="Description"
						problem={problems.get("description")}
						value={step.description ?? ""}
						values={values}
						maxLength={FLOW_LIMITS.text}
						onChange={(description) => onChange({ ...step, description })}
					/>
				</>
			);
		case "update_issue":
			return (
				<>
					{server(step.serverId, (serverId) => onChange({ ...step, serverId }))}
					<FilledText
						single
						label="Issue"
						problem={problems.get("issue")}
						value={step.issue}
						values={values}
						maxLength={200}
						placeholder="WEB-12"
						onChange={(issue) => onChange({ ...step, issue })}
					/>
					<Field label="New status" problem={problems.get("status")}>
						{(field) => (
							<Input
								{...field}
								className="sm:w-60"
								value={step.status ?? ""}
								maxLength={100}
								placeholder="Leave it as it is"
								onChange={(event) => onChange({ ...step, status: event.target.value })}
							/>
						)}
					</Field>
					<FilledText
						label="Comment"
						problem={problems.get("comment")}
						value={step.comment ?? ""}
						values={values}
						maxLength={FLOW_LIMITS.text}
						onChange={(comment) => onChange({ ...step, comment })}
					/>
				</>
			);
		case "condition":
			return (
				<>
					<Field
						label="Value to check"
						problem={problems.get("path")}
						hint={
							<>
								Write a part of a value after a dot: <code>input.title</code>. The flow stops here
								when the condition does not hold.
							</>
						}
					>
						{(field) => (
							<>
								<Input
									{...field}
									className="font-mono"
									value={step.path}
									maxLength={FLOW_LIMITS.path}
									list={`${field.id}-paths`}
									spellCheck={false}
									autoComplete="off"
									onChange={(event) => onChange({ ...step, path: event.target.value })}
								/>
								<datalist id={`${field.id}-paths`}>
									{values.map(({ path, label }) => (
										<option key={path} value={path}>
											{label}
										</option>
									))}
								</datalist>
							</>
						)}
					</Field>
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<Field label="Condition">
							{(field) => (
								<select
									{...field}
									className={SELECT_CLASS}
									value={step.test}
									onChange={(event) =>
										onChange({ ...step, test: event.target.value as typeof step.test })
									}
								>
									{CONDITION_TESTS.map(([test, words]) => (
										<option key={test} value={test}>
											{words}
										</option>
									))}
								</select>
							)}
						</Field>
						{step.test !== "exists" && (
							<Field label="Compared with" problem={problems.get("value")}>
								{(field) => (
									<Input
										{...field}
										value={step.value ?? ""}
										maxLength={FLOW_LIMITS.compared}
										onChange={(event) => onChange({ ...step, value: event.target.value })}
									/>
								)}
							</Field>
						)}
					</div>
				</>
			);
		case "wait":
			return (
				<Span
					label="How long"
					problem={problems.get("seconds")}
					seconds={step.seconds}
					onChange={(seconds) => onChange({ ...step, seconds })}
				/>
			);
		case "http":
			return (
				<HttpFields
					step={step}
					problems={problems}
					values={values}
					choices={choices}
					onChange={onChange}
				/>
			);
	}
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function HttpFields({
	step,
	problems,
	values,
	choices,
	onChange,
}: Omit<Parameters<typeof StepForm>[0], "step"> & { step: StepOf<"http"> }) {
	const add = useRef<HTMLButtonElement>(null);
	const headers = step.headers ?? [];
	const setHeader = (at: number, header: Header) =>
		onChange({ ...step, headers: headers.with(at, header) });
	return (
		<>
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-[8rem_minmax(0,1fr)]">
				<Field label="Method">
					{(field) => (
						<select
							{...field}
							className={SELECT_CLASS}
							value={step.method}
							onChange={(event) =>
								onChange({ ...step, method: event.target.value as typeof step.method })
							}
						>
							{METHODS.map((method) => (
								<option key={method}>{method}</option>
							))}
						</select>
					)}
				</Field>
				<FilledText
					single
					label="Address"
					problem={problems.get("url")}
					value={step.url}
					values={values}
					maxLength={FLOW_LIMITS.url}
					placeholder="https://example.com/hook"
					onChange={(url) => onChange({ ...step, url })}
				/>
			</div>
			<fieldset className="space-y-2">
				<legend className="text-sm font-medium">Headers</legend>
				{headers.map((header, at) => (
					<HeaderRow
						// biome-ignore lint/suspicious/noArrayIndexKey: a header has nothing else to go by
						key={at}
						number={at + 1}
						header={header}
						choices={choices}
						invalid={problems.has("headers")}
						onChange={(changed) => setHeader(at, changed)}
						onRemove={() => {
							onChange({ ...step, headers: headers.toSpliced(at, 1) });
							add.current?.focus();
						}}
					/>
				))}
				{problems.has("headers") && (
					<p className="text-xs text-destructive">{problems.get("headers")}</p>
				)}
				<Button
					ref={add}
					type="button"
					size="sm"
					variant="outline"
					disabled={headers.length >= FLOW_LIMITS.headers}
					onClick={() => onChange({ ...step, headers: [...headers, { name: "", value: "" }] })}
				>
					<Plus />
					Add a header
				</Button>
			</fieldset>
			{step.method !== "GET" && (
				<FilledText
					label="Body"
					problem={problems.get("body")}
					value={step.body ?? ""}
					values={values}
					maxLength={FLOW_LIMITS.text}
					onChange={(body) => onChange({ ...step, body })}
				/>
			)}
			<Field label="Seconds to wait for an answer" problem={problems.get("timeoutSeconds")}>
				{(field) => (
					<Input
						{...field}
						type="number"
						inputMode="numeric"
						min={1}
						max={FLOW_LIMITS.requestSeconds}
						className="w-24"
						value={Number.isFinite(step.timeoutSeconds) ? step.timeoutSeconds : ""}
						onChange={(event) => onChange({ ...step, timeoutSeconds: event.target.valueAsNumber })}
					/>
				)}
			</Field>
		</>
	);
}

const secretKey = ({ envSetId, name }: { envSetId: string; name: string }) => `${envSetId}:${name}`;

function HeaderRow({
	number,
	header,
	choices,
	invalid,
	onChange,
	onRemove,
}: {
	number: number;
	header: Header;
	choices: FlowChoices;
	invalid: boolean;
	onChange: (header: Header) => void;
	onRemove: () => void;
}) {
	const { name, value } = header;
	const sealed = typeof value !== "string";
	const chosen = sealed ? secretKey(value.secret) : "";
	return (
		<div className="grid grid-cols-[1fr_auto] gap-2 rounded-md border p-2 sm:grid-cols-[1fr_1fr_1fr_auto] sm:border-0 sm:p-0">
			<Input
				aria-label={`Header ${number}: name`}
				aria-invalid={invalid || undefined}
				value={name}
				maxLength={100}
				placeholder="Name"
				spellCheck={false}
				autoComplete="off"
				onChange={(event) => onChange({ ...header, name: event.target.value })}
			/>
			<select
				aria-label={`Header ${number}: where the value comes from`}
				className={cn(SELECT_CLASS, "max-sm:col-span-2 max-sm:row-start-2")}
				value={chosen}
				onChange={(event) => {
					const secret = choices.secrets.find((each) => secretKey(each) === event.target.value);
					onChange({
						name,
						value: secret ? { secret: { envSetId: secret.envSetId, name: secret.name } } : "",
					});
				}}
			>
				<option value="">A value written here</option>
				{sealed && !choices.secrets.some((each) => secretKey(each) === chosen) && (
					<option value={chosen}>{value.secret.name}, which was removed</option>
				)}
				{choices.secrets.map((each) => (
					<option key={secretKey(each)} value={secretKey(each)}>
						Secret {each.name} ({each.set})
					</option>
				))}
			</select>
			{sealed ? (
				<p className="self-center text-xs text-muted-foreground max-sm:col-span-2">
					Added as the request is sent, never shown.
				</p>
			) : (
				<Input
					aria-label={`Header ${number}: value`}
					aria-invalid={invalid || undefined}
					className="max-sm:col-span-2"
					value={value}
					maxLength={FLOW_LIMITS.headerValue}
					placeholder="Value"
					spellCheck={false}
					autoComplete="off"
					onChange={(event) => onChange({ name, value: event.target.value })}
				/>
			)}
			<Button
				type="button"
				variant="ghost"
				size="icon"
				className="max-sm:col-start-2 max-sm:row-start-1"
				aria-label={`Remove header ${number}`}
				onClick={onRemove}
			>
				<Trash2 />
			</Button>
		</div>
	);
}
