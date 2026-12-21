import { useEffect, useState } from "react";

export const RECEIPT_STATES = ["pending", "approved", "refused", "expired"] as const;
export type ReceiptState = (typeof RECEIPT_STATES)[number];

const STATE_WORDS: Record<ReceiptState, string> = {
	pending: "Waiting for a person to approve",
	approved: "Approved",
	refused: "Refused",
	expired: "Expired before anyone answered",
};

/**
 * What a PulseGate approval says about one action: what it is for, the receipt's digest, which
 * executor may redeem it, and until when. It only shows the receipt. It approves nothing, and a
 * caller's `allow() === true` is never authorisation: the executor redeems the signed receipt,
 * once, on the server. AI Elements' Confirmation, display only.
 */
export function Confirmation({
	action,
	digest,
	executor,
	expiresAt,
	state,
	now: fixedNow,
}: {
	action: string;
	digest: string;
	executor: string;
	/** Milliseconds since the epoch. */
	expiresAt: number;
	state: ReceiptState;
	/** For tests and server rendering: the time to count from instead of the clock. */
	now?: number;
}) {
	const [now, setNow] = useState(() => fixedNow ?? expiresAt);
	useEffect(() => {
		if (fixedNow !== undefined || state !== "pending") return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [fixedNow, state]);
	const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1_000));
	const shown: ReceiptState = state === "pending" && seconds === 0 ? "expired" : state;
	// The live region speaks every 30 seconds and at the last ten, not every tick.
	const spoken = seconds > 10 ? Math.ceil(seconds / 30) * 30 : seconds;

	return (
		<section
			data-pattern="confirmation"
			aria-label={`Approval for ${action}`}
			className="space-y-2 rounded-lg border p-3"
		>
			<h3 className="font-medium text-sm">{action}</h3>
			<p className="text-sm" data-state={shown}>
				{STATE_WORDS[shown]}
			</p>
			<dl className="grid gap-1 break-all text-xs sm:grid-cols-[auto_1fr] sm:gap-x-4">
				<dt className="text-muted-foreground">Receipt</dt>
				<dd className="font-mono">{digest}</dd>
				<dt className="text-muted-foreground">Redeemed by</dt>
				<dd>{executor}</dd>
			</dl>
			{shown === "pending" && (
				<>
					<p aria-hidden="true" className="text-muted-foreground text-xs tabular-nums">
						{seconds} s left
					</p>
					<p aria-live="polite" className="sr-only">
						{spoken} seconds left to approve
					</p>
				</>
			)}
		</section>
	);
}
