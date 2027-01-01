// @vitest-environment happy-dom
import { act, createElement, type FunctionComponent, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentDialog } from "#/components/registry/agent-dialogs";
import { Route as Home } from "#/routes/index";

const create = vi.hoisted(() => vi.fn());
vi.mock("#/lib/auth-client", () => ({
	authClient: {
		organization: { create },
		useListOrganizations: () => ({ data: [], isPending: false }),
	},
}));
vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useLoaderData: () => undefined,
		useRouteContext: () => ({ session: { user: { email: "ada@example.com" } }, demo: false }),
	}),
	redirect: vi.fn(),
	Link: ({ children, to, target }: { children: ReactNode; to: string; target?: string }) =>
		createElement("a", { href: to, target }, children),
	useRouter: () => ({ navigate: vi.fn(), invalidate: vi.fn() }),
}));
vi.mock("#/components/workspace/context", () => ({ useWorkspace: () => ({ slug: "acme" }) }));
vi.mock("#/lib/registry", () => ({
	getMcpServers: () => Promise.resolve([]),
	getRepositories: () => Promise.resolve([]),
	getModels: () => Promise.resolve([]),
}));

let root: Root;
beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	document.body.innerHTML = "<div id=app></div>";
	root = createRoot(document.getElementById("app") as HTMLElement);
});
afterEach(async () => {
	await act(async () => root.unmount());
	vi.unstubAllGlobals();
});

describe("the first workspace", () => {
	const draw = () =>
		act(async () =>
			root.render(createElement(Home.options.component as FunctionComponent<object>)),
		);

	it("says what somebody who was invited does", async () => {
		await draw();
		expect(document.body.textContent).toContain("open the link they sent");
	});

	it("says a taken URL in plain words", async () => {
		create.mockResolvedValue({
			error: { code: "ORGANIZATION_ALREADY_EXISTS", message: "Organization already exists" },
		});
		await draw();
		await act(async () => {
			const name = document.querySelector("input") as HTMLInputElement;
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(name, "Acme");
			name.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			document
				.querySelector("form")
				?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		expect(document.body.textContent).toContain("That URL is taken. Choose another.");
	});
});

describe("the links out of a new agent", () => {
	it("open in a new tab, so that what is typed stays", async () => {
		await act(async () =>
			root.render(
				createElement(AgentDialog, {
					library: [],
					available: [],
					sandboxOffer: "none" as never,
					onSave: () => Promise.resolve(),
					onClose: () => {},
				}),
			),
		);
		const links = [...document.querySelectorAll("a")];
		expect(links.map((link) => link.textContent)).toEqual(["Settings", "Library"]);
		expect(links.map((link) => link.target)).toEqual(["_blank", "_blank"]);
	});
});
