// @vitest-environment happy-dom
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteError } from "#/components/route-error";
import { Route } from "./forgot-password";

const page = vi.hoisted(() => ({
	legal: undefined as { notice: string } | undefined,
	email: true,
}));
vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ invalidate: vi.fn() }),
	useHydrated: () => true,
	Link: ({ children }: { children: unknown }) => children,
	createFileRoute: () => (options: object) => ({
		...options,
		useLoaderData: () => ({ email: page.email, legal: page.legal }),
		useSearch: () => ({}),
	}),
}));
vi.mock("#/lib/session", () => ({
	getLegalLinks: async () => page.legal,
	getAuthOptions: vi.fn(),
}));
vi.mock("#/lib/auth-client", () => ({
	authClient: { requestPasswordReset: async () => ({ error: null }) },
}));

const notice = "https://legal.test/notice";
const link = () => document.querySelector(`#app p a[href="${notice}"]`);
let root: Root;

beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	page.legal = { notice };
	page.email = true;
	document.body.innerHTML = "<div id=app></div>";
	root = createRoot(document.getElementById("app") as HTMLElement);
});
afterEach(async () => {
	await act(async () => root.unmount());
	vi.unstubAllGlobals();
});

const failed = () =>
	act(async () =>
		root.render(createElement(RouteError, { error: new Error("no"), reset: () => {} })),
	);

describe("a page that failed to load", () => {
	it("links the way to whoever runs the server", async () => {
		await failed();
		expect(link()?.textContent).toBe("legal notice");
	});

	it("says what it said before where there is no legal notice", async () => {
		page.legal = undefined;
		await failed();
		expect(document.body.textContent).toContain("This page could not be loaded.");
		expect(document.body.textContent).not.toContain("legal notice");
	});
});

describe("a reset link asked for", () => {
	it("links the way to a person where the server sends no email", async () => {
		page.email = false;
		const Page = (Route as unknown as { component: FunctionComponent }).component;
		await act(async () => root.render(createElement(Page)));
		expect(link()?.textContent).toBe("legal notice");
	});

	it("says where to turn when nothing arrives", async () => {
		const Page = (Route as unknown as { component: FunctionComponent }).component;
		await act(async () => root.render(createElement(Page)));
		const form = document.querySelector("form") as HTMLFormElement;
		(form.elements.namedItem("email") as HTMLInputElement).value = "ada@example.com";
		await act(async () => {
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		expect(document.body.textContent).toContain("Nothing arrived?");
		// The legal links below the page are in a footer; this one is in the sentence.
		expect(link()?.textContent).toBe("legal notice");
	});
});
