export type HintShell = "posix" | "cmd" | "powershell";

const BARE_POSIX = /^[a-zA-Z0-9_./:=,+@-]+$/;
const BARE_WINDOWS = /^[a-zA-Z0-9_./\\:-]+$/;

/**
 * The shell that will receive the printed hint, inferred from the platform and environment.
 * GATEWEAVE_HINT_SHELL selects it explicitly (posix, cmd or powershell).
 */
export function hintShell(
	platform: NodeJS.Platform = process.platform,
	env: Readonly<Record<string, string | undefined>> = process.env,
): HintShell {
	const explicit = env.GATEWEAVE_HINT_SHELL;
	if (explicit === "posix" || explicit === "cmd" || explicit === "powershell") return explicit;
	if (platform !== "win32") return "posix";
	// Git Bash and MSYS set SHELL and take POSIX quoting.
	if (env.SHELL !== undefined && env.SHELL !== "") return "posix";
	// Stock Windows already has two system PSModulePath entries that cmd inherits, and cmd
	// started from PowerShell inherits its additions too, so the count cannot identify the
	// active shell. Prefer cmd double-quote quoting as the safe fallback; plain paths work in
	// both shells. For PowerShell-specific interpolation ($, backtick) or percent-bearing
	// values, set GATEWEAVE_HINT_SHELL=powershell.
	return "cmd";
}

export function directoryFlag(dir: string, shell: HintShell = hintShell()): string {
	const value = quoteHintArg(dir, shell);
	return dir.startsWith("-") ? ` --dir=${value}` : ` --dir ${value}`;
}

/** Quote a single argument for the shell that will run the printed hint. */
export function quoteHintArg(value: string, shell: HintShell = hintShell()): string {
	if (shell === "posix") {
		return BARE_POSIX.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
	}
	if (shell === "powershell") {
		return BARE_WINDOWS.test(value)
			? value
			: `'${value.replace(/['\u2018-\u201B]/g, (ch) => ch + ch)}'`;
	}
	// Windows file names cannot contain double quotes, but escape any anyway for argv parsing.
	// Trailing backslashes in any quoted segment would escape its closing quote, so double them.
	// Escape % outside double quotes with ^% so cmd does not expand environment variables.
	if (BARE_WINDOWS.test(value)) return value;
	if (value === "") return '""';
	return value
		.split("%")
		.map((part) => {
			if (part === "") return "";
			const escaped = part.replaceAll('"', '\\"').replace(/\\+$/, (run) => run + run);
			return `"${escaped}"`;
		})
		.join("^%");
}
