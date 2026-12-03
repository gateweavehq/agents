export function checkCloudSecrets(
	run: (args: string[]) => {
		status: number | null;
		stdout: string;
		stderr?: string;
		error?: Error;
	},
): void;
