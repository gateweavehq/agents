import { CHAT_PART_LANGUAGE } from "@gateweave/agents-model/chat-parts";
import { Check, Copy } from "lucide-react";
import {
	type ComponentProps,
	isValidElement,
	type JSX,
	lazy,
	memo,
	type ReactNode,
	Suspense,
	useEffect,
	useRef,
	useState,
} from "react";
import { httpUrl } from "#/lib/safe-url";
import { cn } from "#/lib/utils";
import { type MarkdownComponents, renderMarkdown } from "./markdown-render";

/**
 * Loaded when a reply first has a part. A tab opened before a deploy can no longer fetch the file,
 * and then the part shows as its code block.
 */
const ChatPart = lazy(() =>
	import("./chat-part").catch(() => ({
		default: ({ fallback }: { source: string; fallback: ReactNode }) => fallback,
	})),
);

/** Most parts one reply may have drawn; a block after them stays code. */
const MAX_PARTS = 10;

/**
 * An agent's reply, rendered as Markdown (GFM: tables, task lists, strikethrough).
 *
 * The text comes from a model, so it is untrusted. `renderMarkdown` turns Markdown into React
 * elements and shows any raw HTML as text; never make it pass HTML through, which would let the
 * model inject elements. Links go through `httpUrl`, which keeps only `http:` and `https:`. GFM
 * turns a bare address into a link.
 *
 * Nothing in it may widen its container: long words and addresses wrap anywhere, and code blocks
 * and tables scroll on their own.
 *
 * Images become links instead of loading. A model can be talked into writing an image whose URL
 * carries what it read, and the browser would send it off the moment the reply showed.
 *
 * With `parts`, a code block in the language `gateweave-ui` may be drawn as a part of our catalog
 * (`chat-part.tsx`), only at the top level: inside a quote or a list it is somebody's example. A
 * part says that the agent wrote it, so only the text of an agent's own reply may have them: a
 * trigger's message holds an outside sender's words, and a tool's result anybody's.
 *
 * With `receiving`, the reply is still arriving: a part whose block has not closed yet shows as a
 * placeholder of one height, not as half of its JSON. Once it has ended, such a block is code.
 */
export const Markdown = memo(function Markdown({
	children,
	parts = false,
	receiving = false,
}: {
	children: string;
	parts?: boolean;
	receiving?: boolean;
}) {
	const blocks = renderMarkdown(children, components, (url) => httpUrl(url) ?? "");
	return (
		<div className="min-w-0 max-w-full space-y-3 [overflow-wrap:anywhere] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
			{parts ? withParts(blocks, receiving, children) : blocks}
		</div>
	);
});

/** A line that closes a fenced block. The one that opens a part names its language, so is none. */
const CLOSING_FENCE = /(^|[\r\n]) {0,3}(`{3,}|~{3,})[ \t]*$/;

function withParts(blocks: ReactNode[], receiving: boolean, source: string): ReactNode[] {
	let parts = 0;
	// A fence that is still open holds everything after it, so only the last block can be one.
	const open = CLOSING_FENCE.test(source.trimEnd()) ? null : blocks.at(-1);
	return blocks.map((block) => {
		if (!isValidElement<{ children?: ReactNode }>(block) || block.type !== CodeBlock) return block;
		const code = block.props.children;
		if (
			!isValidElement<{ className?: string }>(code) ||
			code.props.className !== `language-${CHAT_PART_LANGUAGE}` ||
			parts++ >= MAX_PARTS
		) {
			return block;
		}
		const coming = <ComingPart key={block.key} />;
		if (block === open) return receiving ? coming : block;
		return (
			<Suspense key={block.key} fallback={receiving ? coming : block}>
				<ChatPart source={textOf(code)} fallback={block} />
			</Suspense>
		);
	});
}

/** Stands where a part will be, at one height however much of it has arrived. */
function ComingPart() {
	return (
		<p
			data-part="coming"
			className="flex h-24 items-center justify-center rounded-lg border border-dashed text-muted-foreground text-xs"
		>
			Preparing a part…
		</p>
	);
}

/** Each element's own props, as the renderer passes them. */
type Components = {
	[Tag in keyof JSX.IntrinsicElements]?: (props: ComponentProps<Tag>) => ReactNode;
};

// The renderer takes any component per tag name; each one here gets the props of its own tag.
const components = {
	a: ({ className, href, ...props }) =>
		href ? (
			<a
				{...props}
				href={href}
				target="_blank"
				rel="noopener noreferrer nofollow"
				className={cn("font-medium underline underline-offset-2 hover:opacity-80", className)}
			/>
		) : (
			<span className={className}>{props.children}</span>
		),
	img: ({ src, alt }) =>
		typeof src === "string" && src ? (
			<a
				href={src}
				target="_blank"
				rel="noopener noreferrer nofollow"
				className="font-medium underline underline-offset-2 hover:opacity-80"
			>
				{alt || "Image"}
			</a>
		) : (
			<span>{alt}</span>
		),
	h1: ({ ...props }) => <h1 className="mt-5 text-lg font-semibold" {...props} />,
	h2: ({ ...props }) => <h2 className="mt-5 text-base font-semibold" {...props} />,
	h3: ({ ...props }) => <h3 className="mt-4 text-sm font-semibold" {...props} />,
	h4: ({ ...props }) => <h4 className="mt-4 text-sm font-semibold" {...props} />,
	h5: ({ ...props }) => <h5 className="mt-4 text-sm font-medium" {...props} />,
	h6: ({ ...props }) => (
		<h6 className="mt-4 text-sm font-medium text-muted-foreground" {...props} />
	),
	ul: ({ className, ...props }) => (
		<ul
			className={cn(
				"list-disc space-y-1 pl-5",
				// GFM task lists carry their own checkboxes.
				className?.includes("contains-task-list") && "list-none pl-0",
				className,
			)}
			{...props}
		/>
	),
	ol: ({ ...props }) => <ol className="list-decimal space-y-1 pl-5" {...props} />,
	blockquote: ({ ...props }) => (
		<blockquote className="border-l-2 pl-3 text-muted-foreground" {...props} />
	),
	hr: () => <hr className="my-4 border-border" />,
	table: ({ ...props }) => (
		<div className="max-w-full overflow-x-auto rounded-lg border">
			<table className="w-full border-collapse text-left text-sm" {...props} />
		</div>
	),
	thead: ({ ...props }) => <thead className="bg-muted/60" {...props} />,
	th: ({ ...props }) => (
		<th className="border-b px-3 py-1.5 font-medium whitespace-nowrap" {...props} />
	),
	td: ({ ...props }) => (
		<td className="border-b px-3 py-1.5 align-top last-of-type:border-r-0" {...props} />
	),
	input: ({ ...props }) => <input className="mr-2 align-middle" {...props} />,
	pre: CodeBlock,
	code: ({ className, ...props }) => (
		// Block code sits inside a `pre`, which gives it its look; this styles inline code.
		<code
			className={cn(
				"rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] [pre_&]:bg-transparent [pre_&]:p-0 [pre_&]:text-[1em]",
				className,
			)}
			{...props}
		/>
	),
} satisfies Components as MarkdownComponents;

/**
 * A button that copies text to the clipboard and briefly shows a check mark.
 * Leaves the button unchanged if the browser denies clipboard access.
 */
export function CopyButton({
	text,
	label,
	className,
}: {
	text: string | (() => string);
	label: string;
	className?: string;
}) {
	const [copied, setCopied] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);

	async function copy() {
		try {
			await navigator.clipboard.writeText(typeof text === "function" ? text() : text);
		} catch {
			return; // Clipboard access was denied; leave the button as it is.
		}
		setCopied(true);
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setCopied(false), 1500);
	}

	return (
		<button
			type="button"
			onClick={copy}
			aria-label={copied ? "Copied" : label}
			className={cn(
				"inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
				className,
			)}
		>
			{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
		</button>
	);
}

function CodeBlock({ children, ...props }: ComponentProps<"pre">) {
	return (
		<div className="group relative min-w-0 max-w-full">
			<pre
				className="max-w-full overflow-x-auto rounded-lg border bg-muted/60 p-3 font-mono text-[0.85em] leading-normal [overflow-wrap:normal]"
				{...props}
			>
				{children}
			</pre>
			<CopyButton
				text={() => textOf(children).replace(/\n$/, "")}
				label="Copy code"
				className="absolute top-1.5 right-1.5 border bg-background/80 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
			/>
		</div>
	);
}

/** The text inside rendered children, for the copy button. */
function textOf(node: ReactNode): string {
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(textOf).join("");
	if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
	return "";
}
