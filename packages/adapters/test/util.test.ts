import { describe, expect, it } from "vitest";
import {
	basename,
	compare,
	dirname,
	firstLine,
	isEnvFile,
	isPlainObject,
	messageOf,
	str,
	truncate,
	under,
	withoutExtension,
} from "../src/util";

describe("under", () => {
	it("splits a skill path at the root or inside a package", () => {
		expect(under(".claude/skills/review/SKILL.md", ".claude/skills")).toEqual({
			prefix: "",
			rest: "review/SKILL.md",
		});
		expect(under("packages/web/.claude/skills/review/SKILL.md", ".claude/skills")).toEqual({
			prefix: "packages/web/",
			rest: "review/SKILL.md",
		});
	});

	it("requires a complete directory name and a non-empty remainder", () => {
		expect(under("my.claude/skills/x", ".claude/skills")).toBeNull();
		expect(under(".claude/skills-old/x", ".claude/skills")).toBeNull();
		expect(under(".claude/skills/", ".claude/skills")).toBeNull();
	});

	it("skips a partial match and uses the first complete segment", () => {
		expect(under("my.claude/skills/.claude/skills/a/.claude/skills/b", ".claude/skills")).toEqual({
			prefix: "my.claude/skills/",
			rest: "a/.claude/skills/b",
		});
	});
});

describe("repository paths", () => {
	it("separates the file name from its directory, including at the repository root", () => {
		expect(basename("AGENTS.md")).toBe("AGENTS.md");
		expect(dirname("AGENTS.md")).toBe("");
		expect(basename("packages/web/AGENTS.md")).toBe("AGENTS.md");
		expect(dirname("packages/web/AGENTS.md")).toBe("packages/web");
	});

	it("removes the requested extension only at the end", () => {
		expect(withoutExtension("review.agent.md", ".agent.md")).toBe("review");
		expect(withoutExtension("review.md.bak", ".md")).toBe("review.md.bak");
	});

	it("recognizes environment files by their last segment", () => {
		expect(isEnvFile(".env")).toBe(true);
		expect(isEnvFile("apps/web/.env.local")).toBe(true);
		expect(isEnvFile("apps/web/env.ts")).toBe(false);
		expect(isEnvFile("apps/web/.environment")).toBe(false);
		expect(isEnvFile(".env.local/example.ts")).toBe(false);
	});
});

describe("truncate", () => {
	it("counts the ellipsis toward the limit only when text is cut", () => {
		expect(truncate("hello", 5)).toBe("hello");
		expect(truncate("hello world", 6)).toBe("hello…");
		expect(truncate("hi", 1)).toBe("…");
	});

	it("keeps a whole emoji or steps back past both UTF-16 units", () => {
		expect(truncate("ab😀c", 4)).toBe("ab…");
		expect(truncate("ab😀cd", 5)).toBe("ab😀…");
	});
});

describe("firstLine", () => {
	it("skips blank lines and empty headings and strips opening heading marks", () => {
		expect(firstLine("\n## Title\nmore")).toBe("Title");
		expect(firstLine("## \r\n\r\n  Plain text  \r\nnext")).toBe("Plain text");
		expect(firstLine("  \n")).toBeNull();
	});
});

describe("configuration and diagnostic values", () => {
	it("accepts dictionaries with or without a prototype, excluding arrays and class instances", () => {
		expect(isPlainObject({})).toBe(true);
		expect(isPlainObject(Object.create(null))).toBe(true);
		expect(isPlainObject([])).toBe(false);
		expect(isPlainObject(new Map())).toBe(false);
		expect(isPlainObject(null)).toBe(false);
	});

	it("keeps only trimmed non-empty strings", () => {
		expect(str("  reviewer \n")).toBe("reviewer");
		expect(str("  ")).toBeNull();
		expect(str(42)).toBeNull();
	});

	it("orders names consistently, including ties", () => {
		expect(compare("a", "b")).toBe(-1);
		expect(compare("b", "b")).toBe(0);
		expect(compare("c", "b")).toBe(1);
	});

	it("limits a diagnostic to the first line and 200 UTF-16 units", () => {
		expect(messageOf(new Error("Missing file\nDetails"))).toBe("Missing file");
		expect(messageOf("x".repeat(201))).toBe(`${"x".repeat(199)}…`);
	});
});
