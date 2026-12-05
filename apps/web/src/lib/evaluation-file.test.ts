import { expect, it, vi } from "vitest";
import { MAX_EVALUATION_FILE_BYTES, readExpectedEvaluationFile } from "./evaluation-file";

it("keeps unchanged and edited CRLF files and their BOM byte for byte", async () => {
	const encoder = new TextEncoder();
	const before = encoder.encode("\uFEFFfirst line\r\nold line\r\n");
	const edited = encoder.encode("\uFEFFfirst line\r\nnew line\r\n");
	for (const bytes of [before, edited]) {
		const file = new File([bytes], "expected.txt");
		const text = await readExpectedEvaluationFile(file);
		expect(encoder.encode(text)).toEqual(bytes);
	}
});

it("refuses oversized files before allocation and malformed or binary input before submit", async () => {
	const tooLarge = new File([new Uint8Array(MAX_EVALUATION_FILE_BYTES + 1)], "large.txt");
	const read = vi.spyOn(tooLarge, "arrayBuffer");
	await expect(readExpectedEvaluationFile(tooLarge)).rejects.toThrow("up to 64 KiB");
	expect(read).not.toHaveBeenCalled();
	for (const bytes of [Uint8Array.of(0xff), Uint8Array.of(0)]) {
		await expect(readExpectedEvaluationFile(new File([bytes], "invalid.txt"))).rejects.toThrow(
			"UTF-8",
		);
	}
});
