/** One message of a conversation, as plain text. AI Elements' Message, without markdown. */
export function Message({ from, text }: { from: "user" | "assistant"; text: string }) {
	return (
		<div
			data-pattern="message"
			data-from={from}
			className={
				from === "user"
					? "ml-auto w-fit max-w-[80%] whitespace-pre-wrap rounded-lg bg-secondary px-3 py-2 text-sm"
					: "whitespace-pre-wrap text-sm"
			}
		>
			<span className="sr-only">{from === "user" ? "You said: " : "The agent said: "}</span>
			{text}
		</div>
	);
}
