// @vitest-environment happy-dom
import { act, createElement, type FunctionComponent, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvitationResult } from "#/components/invitation-page";
import { AppShell } from "#/components/workspace/app-shell";
import { Route as Home } from "#/routes/index";
import { Route as Login } from "#/routes/login";
import { Route as Account } from "#/routes/settings.account";
import { readPendingInvitation, rememberPendingInvitation } from "./pending-invitation";

const ok = () => Promise.resolve({ error: null });
vi.mock("#/lib/auth-client", () => ({
	inAuthorizationFlow: () => false,
	authClient: {
		signOut: () => ok(),
		revokeSessions: () => ok(),
		$fetch: () => ok(),
		signIn: { email: () => ok() },
		signUp: { email: () => ok() },
		useListOrganizations: () => ({ data: [], isPending: false }),
	},
}));

const shown = vi.hoisted(() => ({
	loader: {} as unknown,
	context: {} as Record<string, unknown>,
	clearCache: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useLoaderData: () => shown.loader,
		useRouteContext: () => shown.context,
		useSearch: () => ({}),
	}),
	redirect: vi.fn(),
	Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
	useNavigate: () => vi.fn(),
	useHydrated: () => true,
	useRouterState: () => "/acme",
	useRouter: () => ({
		invalidate: vi.fn(),
		navigate: vi.fn(),
		clearCache: shown.clearCache,
		buildLocation: () => ({ href: "/login?redirect=%2Finvite" }),
	}),
}));

// The menus open on pointer events; only what choosing an entry does is under test.
vi.mock("#/components/ui/dropdown-menu", () => {
	const Shown = ({ children }: { children: ReactNode }) => children;
	return {
		DropdownMenu: Shown,
		DropdownMenuTrigger: Shown,
		DropdownMenuContent: Shown,
		DropdownMenuLabel: Shown,
		DropdownMenuSeparator: () => null,
		DropdownMenuItem: ({ children, onSelect }: { children: ReactNode; onSelect?: () => void }) =>
			onSelect
				? createElement("button", { type: "button", onClick: onSelect }, children)
				: children,
	};
});
vi.mock("#/components/workspace/context", () => ({
	useWorkspace: () => ({
		name: "Acme",
		slug: "acme",
		user: { name: "Ada" },
		legal: undefined,
		demo: false,
	}),
	useMyRole: () => "member",
	isAdmin: () => false,
}));
vi.mock("#/components/members/member-avatar", () => ({ MemberAvatar: () => null }));
vi.mock("#/components/workspace/use-search", () => ({
	useSearch: () => ({ open: vi.fn(), dialog: null }),
}));
vi.mock("#/components/settings/assistants", () => ({ Assistants: () => null }));
vi.mock("#/components/settings/server-settings", () => ({ ServerSettings: () => null }));
vi.mock("#/lib/title", () => ({ useDocumentTitle: () => {} }));

const assign = vi.fn();
let root: Root;

beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	localStorage.clear();
	assign.mockReset();
	shown.clearCache.mockReset();
	vi.spyOn(window.location, "assign").mockImplementation(assign);
	document.body.innerHTML = "<div id=app></div>";
	root = createRoot(document.getElementById("app") as HTMLElement);
	rememberPendingInvitation("inv-1", "one");
	rememberPendingInvitation("inv-2", "two");
});
afterEach(async () => {
	await act(async () => root.unmount());
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const draw = (node: ReactNode) => act(async () => root.render(node));
const press = (name: string) =>
	act(async () => {
		const button = [...document.querySelectorAll("button")].find((b) => b.textContent === name);
		expect(button, name).toBeDefined();
		button?.click();
	});
const submit = () =>
	act(async () =>
		document
			.querySelector("form")
			?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
	);
const page = (route: { options: { component?: unknown } }) =>
	createElement(route.options.component as FunctionComponent);
const kept = () => [readPendingInvitation("one"), readPendingInvitation("two")];

describe("when a session ends in the page", () => {
	it("signing out from a workspace starts a new document and keeps no invitation", async () => {
		await draw(createElement(AppShell, null, "content"));
		await press("Sign out");
		expect(assign).toHaveBeenCalledWith("/login");
		expect(kept()).toEqual([undefined, undefined]);
	});

	it("so does signing out from the list of workspaces", async () => {
		shown.context = { session: { user: { email: "ada@example.com" } }, demo: false };
		shown.loader = undefined;
		await draw(page(Home));
		await press("Sign out");
		expect(assign).toHaveBeenCalledWith("/login");
		expect(kept()).toEqual([undefined, undefined]);
	});

	it("signing out everywhere keeps no invitation", async () => {
		shown.context = {
			account: { name: "Ada", email: "ada@example.com", demo: false, hasPassword: true },
		};
		await draw(page(Account));
		await press("Sign out everywhere");
		expect(kept()).toEqual([undefined, undefined]);
		expect(document.querySelector('a[href="/login"]')).not.toBeNull();
	});

	it("deleting the account keeps no invitation", async () => {
		shown.context = {
			account: { name: "Ada", email: "ada@example.com", demo: false, hasPassword: true },
		};
		await draw(page(Account));
		await press("Delete account");
		await act(async () =>
			document
				.querySelector("#delete-password")
				?.closest("form")
				?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
		);
		expect(kept()).toEqual([undefined, undefined]);
	});

	it("switching account keeps only the invitation being answered", async () => {
		await draw(
			createElement(InvitationResult, {
				invitationId: "inv-2",
				preview: {
					invitation: {
						workspaceName: "Acme",
						workspaceSlug: "acme",
						inviterName: "Bo",
						email: "cy@example.com",
						role: "member",
						expiresAt: Date.now() + 60_000,
					},
					viewer: { email: "ada@example.com", emailVerified: true },
					verificationRequired: false,
				} as never,
				legal: undefined,
				returnTo: "/invite?flow=two",
			}),
		);
		await press("Switch account");
		expect(assign).toHaveBeenCalledWith("/login?redirect=%2Finvite");
		expect(kept()).toEqual([undefined, "inv-2"]);
	});

	it("signing in starts a new document, for a session that ended by itself", async () => {
		shown.loader = { demo: false, email: false };
		await draw(page(Login));
		await submit();
		expect(assign).toHaveBeenCalledWith("/");
	});

	it("a sign-up that has to be verified keeps the page and drops what it had loaded", async () => {
		shown.loader = { demo: false, email: true };
		await draw(page(Login));
		await press("Create an account");
		await submit();
		expect(assign).not.toHaveBeenCalled();
		expect(shown.clearCache).toHaveBeenCalled();
	});
});
