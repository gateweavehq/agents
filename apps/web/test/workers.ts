/** A request's headers as Cloudflare sets them for a Worker on `zone`, whoever runs it. */
export function fromWorkerOn(zone: string): Record<string, string> {
	return { "cf-connecting-ip": "2a06:98c0:3600::103", "cf-worker": zone };
}

/** More deliveries than the limit takes (300 in ten seconds), with what comes free while they are sent. */
export const PAST_THE_LIMIT = 600;

/**
 * Runs `work` while `junk` goes on, having sent enough of it to pass the limit. A limit gives back an
 * allowance every so often, so what comes after the junk has stopped gets through whoever it counts
 * against, and would prove nothing.
 *
 * The first wave goes in one parallel burst on purpose. A leaky-bucket limit refills continuously,
 * so a burst only overflows it when the requests reach the limiter faster than it refills — and the
 * limiter runs before any of a request's expensive work, so requests already in flight arrive at it
 * densely however slow their responses are. Sending the wave in small serial batches instead makes
 * the test depend on round-trip latency outrunning the refill, which a loaded machine running many
 * suites in parallel cannot promise.
 */
export async function whileJunkGoesOn<T>(
	junk: () => Promise<Response>,
	enough: number,
	work: () => Promise<T>,
): Promise<{ answer: T; statuses: Set<number> }> {
	const statuses = new Set<number>();
	const someJunk = async (size: number) => {
		const answers = await Promise.all(Array.from({ length: size }, junk));
		for (const answer of answers) statuses.add(answer.status);
	};
	await someJunk(enough);
	let done = false;
	const going = (async () => {
		while (!done) await someJunk(2);
	})();
	try {
		return { answer: await work(), statuses };
	} finally {
		done = true;
		await going;
	}
}
