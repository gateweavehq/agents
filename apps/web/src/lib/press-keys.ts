/**
 * The key a press or a filled form is sent with, so that the server makes its thing once. The same
 * `what` gets the same key until an answer has come, so sending it again after a lost answer finds
 * what the first one made. A changed form is another `what`, and so another key.
 */
export function pressKeys() {
	const kept = new Map<string, string>();
	return {
		keyOf(what: string): string {
			const key = kept.get(what) ?? crypto.randomUUID();
			kept.set(what, key);
			return key;
		},
		/** The answer came: pressing again is meant. */
		answered(what: string): void {
			kept.delete(what);
		},
	};
}
