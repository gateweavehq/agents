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
 *
 * Only a caller that read the receipt from PulseGate itself passes `verified`. Anything else, such
 * as a receipt a model drew through the catalog, is labelled unverified, and its state is shown as
 * the model's claim, never as an approval.
 */
export function Confirmation({
	action,
	digest,
	executor,
	expiresAt,
	state,
	verified = false,
	now: fixedNow,
}: {
	action: string;
	digest: string;
	executor: string;
	/** Milliseconds since the epoch. */
	expiresAt: number;
	state: ReceiptState;
	/** True only when the receipt was read from PulseGate, not taken from a model or a request. */
	verified?: boolean;
	/** A trusted time to count from instead of the browser's clock, for tests and server rendering. */
	now?: number;
}) {
	// Without a trusted time, the server and the first paint cannot know whether a pending receipt
	// is still open, so they say neither "pending" nor "expired" until the browser's clock runs.
	const [now, setNow] = useState<number | undefined>(fixedNow);
	useEffect(() => {
		if (fixedNow !== undefined || state !== "pending") return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [fixedNow, state]);
	const seconds = now === undefined ? undefined : Math.max(0, Math.ceil((expiresAt - now) / 1_000));
	const shown: ReceiptState | "unknown" =
		state !== "pending"
			? state
			: seconds === undefined
				? "unknown"
				: seconds === 0
					? "expired"
					: state;
	// The live region speaks every 30 seconds and at the last ten, not every tick.
	const spoken = seconds === undefined || seconds <= 10 ? seconds : Math.ceil(seconds / 30) * 30;
	const words = shown === "unknown" ? "Checking whether it is still open" : STATE_WORDS[shown];

	return (
		<section
			data-pattern="confirmation"
			aria-label={`Approval for ${action}`}
			data-verified={verified}
			className="space-y-2 rounded-lg border p-3"
		>
			<h3 className="font-medium text-sm">{action}</h3>
			{!verified && (
				<p className="font-medium text-amber-700 text-xs dark:text-amber-300">
					Unverified: shown as it was sent, not checked against a signed receipt.
				</p>
			)}
			<p className="text-sm" data-state={shown}>
				{verified ? words : `Claimed state: ${words}`}
			</p>
			<dl className="grid gap-1 break-all text-xs sm:grid-cols-[auto_1fr] sm:gap-x-4">
				<dt className="text-muted-foreground">Receipt</dt>
				<dd className="font-mono">{digest}</dd>
				<dt className="text-muted-foreground">Executor allowed to redeem it</dt>
				<dd>{executor}</dd>
			</dl>
			{shown === "pending" && seconds !== undefined && (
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
