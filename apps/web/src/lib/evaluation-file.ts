export const MAX_EVALUATION_FILE_BYTES = 64 * 1024;

/** Use the sandbox's UTF-8 text boundary and keep BOM and line endings in the hashed bytes. */
export function decodeEvaluationText(bytes: Uint8Array): string | null {
	if (bytes.includes(0)) return null;
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return null;
	}
}

export async function readExpectedEvaluationFile(file: File): Promise<string> {
	const invalid = "Choose a UTF-8 expected result file up to 64 KiB.";
	if (file.size > MAX_EVALUATION_FILE_BYTES) throw new Error(invalid);
	const bytes = new Uint8Array(await file.arrayBuffer());
	const text = decodeEvaluationText(bytes);
	if (bytes.length > MAX_EVALUATION_FILE_BYTES || text === null) throw new Error(invalid);
	return text;
}
