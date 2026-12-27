export function run(
	args: string[],
	refuse?: number | string,
): Promise<{
	calls: {
		path: string;
		auth?: string;
		body: { uuid: string; timestamp: string; properties: Record<string, unknown> };
	}[];
	code: number | null;
	output: string;
}>;
