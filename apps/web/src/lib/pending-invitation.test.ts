import { afterEach, describe, expect, it, vi } from "vitest";
import { invitationLink } from "./invitation-link";
import {
	clearPendingInvitation,
	invitationForPage,
	invitationIdFromHash,
	newInvitationFlow,
	readPendingInvitation,
	rememberPendingInvitation,
} from "./pending-invitation";

function stubStorage() {
	const values = new Map<string, string>();
	vi.stubGlobal("window", {
		localStorage: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value),
			removeItem: (key: string) => values.delete(key),
		},
	});
	return values;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("invitationLink", () => {
	it("keeps the bearer id in the fragment", () => {
		expect(invitationLink("https://track.example", "invite id")).toBe(
			"https://track.example/invite#invite%20id",
		);
	});
});

describe("invitationIdFromHash", () => {
	it("reads a bounded id and refuses a missing or path-shaped one", () => {
		expect(invitationIdFromHash("#abc%20123")).toBe("abc 123");
		expect(invitationIdFromHash("")).toBeUndefined();
		expect(invitationIdFromHash("#")).toBeUndefined();
		expect(invitationIdFromHash("#a/b")).toBeUndefined();
	});
});

describe("invitationForPage", () => {
	it("uses a valid fragment before the stored handoff", () => {
		expect(invitationForPage("#fresh", "stored")).toEqual({
			kind: "invitation",
			invitationId: "fresh",
			fromHash: "fresh",
		});
	});

	it("uses the stored handoff only when there is no fragment", () => {
		expect(invitationForPage("", "stored")).toEqual({
			kind: "invitation",
			invitationId: "stored",
			fromHash: undefined,
		});
	});

	it("treats a malformed fragment as missing rather than falling back to storage", () => {
		expect(invitationForPage("#a/b", "stored")).toEqual({ kind: "malformed" });
	});
});

describe("pending invitation storage", () => {
	it("keeps, reads and clears one flow's browser handoff", () => {
		stubStorage();
		const flow = newInvitationFlow();
		rememberPendingInvitation("invitation-1", flow, 1_000);
		expect(readPendingInvitation(flow, 1_001)).toBe("invitation-1");
		clearPendingInvitation(flow);
		expect(readPendingInvitation(flow, 1_001)).toBeUndefined();
	});

	it("keeps parallel invitation flows apart", () => {
		stubStorage();
		const first = newInvitationFlow();
		const second = newInvitationFlow();
		rememberPendingInvitation("invitation-1", first, 1_000);
		rememberPendingInvitation("invitation-2", second, 1_000);
		expect(readPendingInvitation(first, 1_001)).toBe("invitation-1");
		expect(readPendingInvitation(second, 1_001)).toBe("invitation-2");
		clearPendingInvitation(first);
		expect(readPendingInvitation(first, 1_001)).toBeUndefined();
		expect(readPendingInvitation(second, 1_001)).toBe("invitation-2");
	});

	it("reads and clears the legacy single-entry handoff", () => {
		stubStorage();
		rememberPendingInvitation("legacy-invitation", undefined, 1_000);
		expect(readPendingInvitation(undefined, 1_001)).toBe("legacy-invitation");
		clearPendingInvitation();
		expect(readPendingInvitation(undefined, 1_001)).toBeUndefined();
	});

	it("fails when the browser has no storage or refuses to keep the handoff", () => {
		vi.stubGlobal("window", {});
		expect(rememberPendingInvitation("invitation-1", newInvitationFlow(), 1_000)).toBe(false);

		vi.stubGlobal("window", {
			localStorage: {
				setItem: () => {
					throw new Error("full");
				},
				getItem: () => {
					throw new Error("blocked");
				},
				removeItem: () => {
					throw new Error("blocked");
				},
			},
		});
		expect(rememberPendingInvitation("invitation-1", newInvitationFlow(), 1_000)).toBe(false);
		expect(readPendingInvitation(newInvitationFlow(), 1_001)).toBeUndefined();
		expect(() => clearPendingInvitation()).not.toThrow();
	});

	it("expires a stale handoff", () => {
		stubStorage();
		const flow = newInvitationFlow();
		rememberPendingInvitation("invitation-1", flow, 1_000);
		expect(readPendingInvitation(flow, 1_000 + 8 * 24 * 60 * 60 * 1000)).toBeUndefined();
	});
});
