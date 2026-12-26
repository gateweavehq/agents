/**
 * SHA-256 of a text's UTF-8 bytes, as hex, without Node's crypto (the model package has no Node
 * types) and without waiting (Web Crypto's digest is a promise). For the recordings that keep a
 * long value as its digest, so every part of it still counts.
 */
const K = Uint32Array.from(
	"428a2f98 71374491 b5c0fbcf e9b5dba5 3956c25b 59f111f1 923f82a4 ab1c5ed5 d807aa98 12835b01 243185be 550c7dc3 72be5d74 80deb1fe 9bdc06a7 c19bf174 e49b69c1 efbe4786 0fc19dc6 240ca1cc 2de92c6f 4a7484aa 5cb0a9dc 76f988da 983e5152 a831c66d b00327c8 bf597fc7 c6e00bf3 d5a79147 06ca6351 14292967 27b70a85 2e1b2138 4d2c6dfc 53380d13 650a7354 766a0abb 81c2c92e 92722c85 a2bfe8a1 a81a664b c24b8b70 c76c51a3 d192e819 d6990624 f40e3585 106aa070 19a4c116 1e376c08 2748774c 34b0bcb5 391c0cb3 4ed8aa4a 5b9cca4f 682e6ff3 748f82ee 78a5636f 84c87814 8cc70208 90befffa a4506ceb bef9a3f7 c67178f2"
		.split(" ")
		.map((word) => Number.parseInt(word, 16)),
);

export function sha256(text: string): string {
	const bytes = new TextEncoder().encode(text);
	const length = Math.ceil((bytes.length + 9) / 64) * 64;
	const padded = new Uint8Array(length);
	padded.set(bytes);
	padded[bytes.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(length - 8, Math.floor((bytes.length * 8) / 2 ** 32));
	view.setUint32(length - 4, (bytes.length * 8) >>> 0);
	const h = Uint32Array.from([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
	]);
	const w = new Uint32Array(64);
	const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n));
	for (let block = 0; block < length; block += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
		for (let i = 16; i < 64; i++) {
			const a = w[i - 15] as number;
			const b = w[i - 2] as number;
			const s0 = rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3);
			const s1 = rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10);
			w[i] = ((w[i - 16] as number) + s0 + (w[i - 7] as number) + s1) >>> 0;
		}
		let [a, b, c, d, e, f, g, hh] = h as unknown as number[];
		for (let i = 0; i < 64; i++) {
			const t1 =
				((hh as number) +
					(rotate(e as number, 6) ^ rotate(e as number, 11) ^ rotate(e as number, 25)) +
					(((e as number) & (f as number)) ^ (~(e as number) & (g as number))) +
					(K[i] as number) +
					(w[i] as number)) >>>
				0;
			const t2 =
				((rotate(a as number, 2) ^ rotate(a as number, 13) ^ rotate(a as number, 22)) +
					(((a as number) & (b as number)) ^
						((a as number) & (c as number)) ^
						((b as number) & (c as number)))) >>>
				0;
			[hh, g, f, e, d, c, b, a] = [g, f, e, ((d as number) + t1) >>> 0, c, b, a, (t1 + t2) >>> 0];
		}
		[a, b, c, d, e, f, g, hh].forEach((value, i) => {
			h[i] = ((h[i] as number) + (value as number)) >>> 0;
		});
	}
	return [...h].map((word) => word.toString(16).padStart(8, "0")).join("");
}
