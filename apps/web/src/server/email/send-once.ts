/** The little of a Durable Object's key-value storage that remembers what was sent. */
export interface SentRecord {
	get(key: string): unknown;
	put(key: string, value: boolean): void;
}

/**
 * Sends to each address once: what was delivered is recorded under `key` and the address, so
 * trying again after one address failed does not mail the others again. Throws if any failed.
 */
export async function sendOnce<T extends { email: string }>(
	sent: SentRecord,
	key: string,
	recipients: readonly T[],
	send: (recipient: T) => Promise<void>,
): Promise<void> {
	const deliveries = await Promise.allSettled(
		recipients.map(async (recipient) => {
			const delivered = `${key}:${recipient.email}`;
			if (sent.get(delivered)) return;
			await send(recipient);
			sent.put(delivered, true);
		}),
	);
	if (deliveries.some(({ status }) => status === "rejected")) {
		throw new Error(`Not every address could be mailed: ${key}`);
	}
}
