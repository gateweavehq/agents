export function run(
	args: string[],
	refuse?: number,
): Promise<{
	calls: { path: string; auth?: string; body: { properties: Record<string, unknown> } }[];
	code: number | null;
	output: string;
}>;
