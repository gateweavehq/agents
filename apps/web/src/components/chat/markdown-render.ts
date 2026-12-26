import type {
	Definition,
	FootnoteDefinition,
	Nodes as MdastNodes,
	Parents as MdastParents,
	Root,
} from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { normalizeUri } from "micromark-util-sanitize-uri";
import { type ComponentType, createElement, type ReactNode } from "react";

// Markdown to React without react-markdown's unified, remark-rehype and hast-util-to-jsx-runtime.
// The parser is the same one react-markdown uses (micromark with GitHub's extensions), so the
// syntax tree is the same. From there this follows mdast-util-to-hast 13 and react-markdown 10
// step by step: the same elements, attributes and line breaks between them, HTML in the text as
// text, and every link and image address through `urlTransform`. markdown-render.test.ts holds it
// to react-markdown's recorded markup.
//
// The same file as Track's apps/web/src/components/markdown-render.ts (track #605): fix both.

/** The few elements the tree turns into, before they become React elements. */
type HNode = HElement | HText;
interface HElement {
	type: "element";
	tagName: string;
	properties: Record<string, unknown>;
	children: HNode[];
}
interface HText {
	type: "text";
	value: string;
}

export type MarkdownComponents = Partial<Record<string, ComponentType<Record<string, unknown>>>>;
export type UrlTransform = (url: string, key: string) => string;

const CLOBBER = "user-content-";

export function renderMarkdown(
	source: string,
	components: MarkdownComponents,
	urlTransform: UrlTransform,
): ReactNode[] {
	const tree = fromMarkdown(source, {
		extensions: [gfm()],
		mdastExtensions: [gfmFromMarkdown()],
	});
	const children = toHast(tree);
	return children.map((child, index) => toReact(child, index, components, urlTransform));
}

// ---- mdast to the element tree (mdast-util-to-hast) ------------------------------------------

interface State {
	definitions: Map<string, Definition>;
	footnotes: Map<string, FootnoteDefinition>;
	footnoteOrder: string[];
	footnoteCounts: Map<string, number>;
}

function toHast(tree: Root): HNode[] {
	const state: State = {
		definitions: new Map(),
		footnotes: new Map(),
		footnoteOrder: [],
		footnoteCounts: new Map(),
	};
	collectDefinitions(tree, state);
	const children = wrap(all(state, tree), false);
	const foot = footer(state);
	if (foot) children.push(text("\n"), foot);
	return children;
}

function collectDefinitions(node: MdastNodes, state: State) {
	if (node.type === "definition") {
		const id = node.identifier.toUpperCase();
		if (!state.definitions.has(id)) state.definitions.set(id, node);
	} else if (node.type === "footnoteDefinition") {
		const id = node.identifier.toUpperCase();
		if (!state.footnotes.has(id)) state.footnotes.set(id, node);
	}
	if ("children" in node) for (const child of node.children) collectDefinitions(child, state);
}

function text(value: string): HText {
	return { type: "text", value };
}

function element(
	tagName: string,
	properties: Record<string, unknown>,
	children: HNode[],
): HElement {
	return { type: "element", tagName, properties, children };
}

function wrap(nodes: HNode[], loose: boolean): HNode[] {
	const result: HNode[] = [];
	if (loose) result.push(text("\n"));
	nodes.forEach((node, index) => {
		if (index) result.push(text("\n"));
		result.push(node);
	});
	if (loose && nodes.length > 0) result.push(text("\n"));
	return result;
}

function all(state: State, parent: MdastParents): HNode[] {
	const values: HNode[] = [];
	const nodes = parent.children as MdastNodes[];
	nodes.forEach((node, index) => {
		const result = one(state, node, parent);
		if (result === undefined) return;
		const list = Array.isArray(result) ? result : [result];
		if (index && nodes[index - 1]?.type === "break" && !Array.isArray(result)) {
			if (result.type === "text") result.value = trimSpaceStart(result.value);
			else if (result.children[0]?.type === "text") {
				result.children[0].value = trimSpaceStart(result.children[0].value);
			}
		}
		values.push(...list);
	});
	return values;
}

function one(state: State, node: MdastNodes, parent: MdastParents): HNode | HNode[] | undefined {
	switch (node.type) {
		case "blockquote":
			return element("blockquote", {}, wrap(all(state, node), true));
		case "break":
			return [element("br", {}, []), text("\n")];
		case "code": {
			const properties: Record<string, unknown> = {};
			const language = node.lang ? node.lang.split(/\s+/) : [];
			if (language.length > 0) properties.className = [`language-${language[0]}`];
			const code = element("code", properties, [text(node.value ? `${node.value}\n` : "")]);
			return element("pre", {}, [code]);
		}
		case "delete":
			return element("del", {}, all(state, node));
		case "emphasis":
			return element("em", {}, all(state, node));
		case "footnoteReference":
			return footnoteReference(state, node.identifier);
		case "heading":
			return element(`h${node.depth}`, {}, all(state, node));
		case "html":
			// react-markdown shows HTML in the text as the text it is.
			return text(node.value);
		case "image": {
			const properties: Record<string, unknown> = { src: normalizeUri(node.url) };
			if (node.alt !== null && node.alt !== undefined) properties.alt = node.alt;
			if (node.title !== null && node.title !== undefined) properties.title = node.title;
			return element("img", properties, []);
		}
		case "imageReference": {
			const definition = state.definitions.get(node.identifier.toUpperCase());
			if (!definition) return revert(state, node);
			const properties: Record<string, unknown> = { src: normalizeUri(definition.url || "") };
			if (node.alt !== null && node.alt !== undefined) properties.alt = node.alt;
			if (definition.title !== null && definition.title !== undefined) {
				properties.title = definition.title;
			}
			return element("img", properties, []);
		}
		case "inlineCode":
			return element("code", {}, [text(node.value.replace(/\r?\n|\r/g, " "))]);
		case "link": {
			const properties: Record<string, unknown> = { href: normalizeUri(node.url) };
			if (node.title !== null && node.title !== undefined) properties.title = node.title;
			return element("a", properties, all(state, node));
		}
		case "linkReference": {
			const definition = state.definitions.get(node.identifier.toUpperCase());
			if (!definition) return revert(state, node);
			const properties: Record<string, unknown> = { href: normalizeUri(definition.url || "") };
			if (definition.title !== null && definition.title !== undefined) {
				properties.title = definition.title;
			}
			return element("a", properties, all(state, node));
		}
		case "list": {
			const properties: Record<string, unknown> = {};
			const results = all(state, node);
			if (typeof node.start === "number" && node.start !== 1) properties.start = node.start;
			if (
				results.some(
					(child) =>
						child.type === "element" &&
						(child.properties.className as string[] | undefined)?.includes("task-list-item"),
				)
			) {
				properties.className = ["contains-task-list"];
			}
			return element(node.ordered ? "ol" : "ul", properties, wrap(results, true));
		}
		case "listItem":
			return listItem(state, node, parent);
		case "paragraph":
			return element("p", {}, all(state, node));
		case "strong":
			return element("strong", {}, all(state, node));
		case "table":
			return table(state, node);
		case "text":
			return text(trimLines(node.value));
		case "thematicBreak":
			return element("hr", {}, []);
		case "definition":
		case "footnoteDefinition":
		case "yaml":
			return undefined;
		default:
			// Nodes GitHub's Markdown does not make (mdast-util-to-hast's unknown handler).
			return "value" in node
				? text(String(node.value))
				: element("div", {}, "children" in node ? all(state, node as MdastParents) : []);
	}
}

function listItem(
	state: State,
	node: Extract<MdastNodes, { type: "listItem" }>,
	parent: MdastParents,
): HElement {
	const results = all(state, node);
	const loose = parent.type === "list" ? listLoose(parent) : listItemLoose(node);
	const properties: Record<string, unknown> = {};
	const children: HNode[] = [];
	if (typeof node.checked === "boolean") {
		const head = results[0];
		let paragraph: HElement;
		if (head && head.type === "element" && head.tagName === "p") {
			paragraph = head;
		} else {
			paragraph = element("p", {}, []);
			results.unshift(paragraph);
		}
		if (paragraph.children.length > 0) paragraph.children.unshift(text(" "));
		paragraph.children.unshift(
			element("input", { type: "checkbox", checked: node.checked, disabled: true }, []),
		);
		properties.className = ["task-list-item"];
	}
	results.forEach((child, index) => {
		const isParagraph = child.type === "element" && child.tagName === "p";
		if (loose || index !== 0 || !isParagraph) children.push(text("\n"));
		if (isParagraph && !loose) children.push(...child.children);
		else children.push(child);
	});
	const tail = results[results.length - 1];
	if (tail && (loose || tail.type !== "element" || tail.tagName !== "p")) {
		children.push(text("\n"));
	}
	return element("li", properties, children);
}

function listLoose(node: Extract<MdastNodes, { type: "list" }>): boolean {
	let loose = node.spread || false;
	for (let index = 0; !loose && index < node.children.length; index++) {
		const child = node.children[index];
		if (child) loose = listItemLoose(child);
	}
	return loose;
}

function listItemLoose(node: Extract<MdastNodes, { type: "listItem" }>): boolean {
	const { spread } = node;
	return spread === null || spread === undefined ? node.children.length > 1 : spread;
}

function table(state: State, node: Extract<MdastNodes, { type: "table" }>): HElement {
	const rows = node.children.map((row, rowIndex) => {
		const tagName = rowIndex === 0 ? "th" : "td";
		const length = node.align ? node.align.length : row.children.length;
		const cells: HNode[] = [];
		for (let cellIndex = 0; cellIndex < length; cellIndex++) {
			const cell = row.children[cellIndex];
			const properties: Record<string, unknown> = {};
			const align = node.align ? node.align[cellIndex] : undefined;
			if (align) properties.align = align;
			cells.push(element(tagName, properties, cell ? all(state, cell) : []));
		}
		return element("tr", {}, wrap(cells, true));
	});
	const content: HNode[] = [];
	const first = rows.shift();
	if (first) content.push(element("thead", {}, wrap([first], true)));
	if (rows.length > 0) content.push(element("tbody", {}, wrap(rows, true)));
	return element("table", {}, wrap(content, true));
}

function revert(
	state: State,
	node: Extract<MdastNodes, { type: "linkReference" | "imageReference" }>,
): HNode[] {
	let suffix = "]";
	if (node.referenceType === "collapsed") suffix += "[]";
	else if (node.referenceType === "full") suffix += `[${node.label || node.identifier}]`;
	if (node.type === "imageReference") return [text(`![${node.alt}${suffix}`)];
	const contents = all(state, node);
	const head = contents[0];
	if (head && head.type === "text") head.value = `[${head.value}`;
	else contents.unshift(text("["));
	const tail = contents[contents.length - 1];
	if (tail && tail.type === "text") tail.value += suffix;
	else contents.push(text(suffix));
	return contents;
}

function footnoteReference(state: State, identifier: string): HElement {
	const id = identifier.toUpperCase();
	const safeId = normalizeUri(id.toLowerCase());
	const index = state.footnoteOrder.indexOf(id);
	let counter: number;
	let reuse = state.footnoteCounts.get(id);
	if (reuse === undefined) {
		reuse = 0;
		state.footnoteOrder.push(id);
		counter = state.footnoteOrder.length;
	} else {
		counter = index + 1;
	}
	reuse += 1;
	state.footnoteCounts.set(id, reuse);
	const link = element(
		"a",
		{
			href: `#${CLOBBER}fn-${safeId}`,
			id: `${CLOBBER}fnref-${safeId}${reuse > 1 ? `-${reuse}` : ""}`,
			"data-footnote-ref": true,
			"aria-describedby": "footnote-label",
		},
		[text(String(counter))],
	);
	return element("sup", {}, [link]);
}

function footer(state: State): HElement | undefined {
	const items: HNode[] = [];
	// Not a snapshot: rendering a footnote can add another one to the list, when it refers to it.
	for (let referenceIndex = 0; referenceIndex < state.footnoteOrder.length; referenceIndex++) {
		const definition = state.footnotes.get(state.footnoteOrder[referenceIndex] as string);
		if (!definition) continue;
		const content = all(state, definition);
		const id = definition.identifier.toUpperCase();
		const safeId = normalizeUri(id.toLowerCase());
		const backReferences: HNode[] = [];
		const counts = state.footnoteCounts.get(id) ?? 0;
		for (let rereference = 1; rereference <= counts; rereference++) {
			if (backReferences.length > 0) backReferences.push(text(" "));
			const back: HNode[] = [text("↩")];
			if (rereference > 1) back.push(element("sup", {}, [text(String(rereference))]));
			backReferences.push(
				element(
					"a",
					{
						href: `#${CLOBBER}fnref-${safeId}${rereference > 1 ? `-${rereference}` : ""}`,
						"data-footnote-backref": "",
						"aria-label": `Back to reference ${referenceIndex + 1}${rereference > 1 ? `-${rereference}` : ""}`,
						className: ["data-footnote-backref"],
					},
					back,
				),
			);
		}
		const tail = content[content.length - 1];
		if (tail && tail.type === "element" && tail.tagName === "p") {
			const tailTail = tail.children[tail.children.length - 1];
			if (tailTail && tailTail.type === "text") tailTail.value += " ";
			else tail.children.push(text(" "));
			tail.children.push(...backReferences);
		} else {
			content.push(...backReferences);
		}
		items.push(element("li", { id: `${CLOBBER}fn-${safeId}` }, wrap(content, true)));
	}
	if (items.length === 0) return undefined;
	return element("section", { "data-footnotes": true, className: ["footnotes"] }, [
		element("h2", { className: ["sr-only"], id: "footnote-label" }, [text("Footnotes")]),
		text("\n"),
		element("ol", {}, wrap(items, true)),
		text("\n"),
	]);
}

function trimSpaceStart(value: string): string {
	return value.replace(/^[\t ]+/, "");
}

/** Spaces and tabs around line endings go, as mdast-util-to-hast's trim-lines removes them. */
function trimLines(value: string): string {
	const lines = value.split(/(\r?\n|\r)/);
	return lines
		.map((line, index) => {
			if (index % 2 === 1) return line;
			let start = 0;
			let end = line.length;
			if (index > 0) while (line[start] === " " || line[start] === "\t") start++;
			if (index < lines.length - 1) {
				while (end > start && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
			}
			return line.slice(start, end);
		})
		.join("");
}

// ---- the element tree to React (react-markdown's post step and hast-util-to-jsx-runtime) -----

const TABLE_ELEMENTS = new Set(["table", "tbody", "thead", "tfoot", "tr"]);
const URL_ATTRIBUTES: Record<string, string[]> = { href: ["a"], src: ["img"] };

function toReact(
	node: HNode,
	key: number,
	components: MarkdownComponents,
	urlTransform: UrlTransform,
): ReactNode {
	if (node.type === "text") return node.value;
	const props: Record<string, unknown> = { key: `${node.tagName}-${key}` };
	let textAlign: unknown;
	for (const [name, value] of Object.entries(node.properties)) {
		// A false stays: React has to hear that a box is no longer checked when the text of a mounted view changes.
		if (value === undefined || value === null) continue;
		if (name === "className") props.className = (value as string[]).join(" ");
		else if (name === "align" && (node.tagName === "td" || node.tagName === "th")) {
			textAlign = value;
		} else if (URL_ATTRIBUTES[name]?.includes(node.tagName)) {
			props[name] = urlTransform(String(value || ""), name);
		} else props[name] = value;
	}
	if (textAlign) props.style = { textAlign };
	let children = node.children;
	if (TABLE_ELEMENTS.has(node.tagName)) {
		children = children.filter(
			(child) => child.type !== "text" || /[^\t\n\f\r ]/.test(child.value),
		);
	}
	const rendered = children.map((child, index) => toReact(child, index, components, urlTransform));
	const component = components[node.tagName];
	return createElement(component ?? node.tagName, props, ...(rendered.length > 0 ? rendered : []));
}
