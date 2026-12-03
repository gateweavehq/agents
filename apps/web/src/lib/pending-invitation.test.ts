import { afterEach, describe, expect, it, vi } from "vitest";
import { invitationLink } from "./invitation-link";
import {
	clearPendingInvitation,
	invitationForPage,
	invitationIdFromHash,
	newInvitationFlow,
	openInvitationLink,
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

describe("openInvitationLink", () => {
	function memoryStorage() {
		const values = new Map<string, string>();
		return {
			values,
			get length() {
				return values.size;
			},
			key: (index: number) => [...values.keys()][index] ?? null,
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value),
			removeItem: (key: string) => void values.delete(key),
		};
	}

	function invitation(opened: ReturnType<typeof openInvitationLink>) {
		if (opened.kind !== "invitation") throw new Error(`expected an invitation, got ${opened.kind}`);
		return opened;
	}

	it("keeps a fragment under a new flow, clears the address once and returns the id", () => {
		const storage = memoryStorage();
		const cleared: (string | undefined)[] = [];
		const opened = invitation(
			openInvitationLink("#fresh", undefined, storage, (flow) => cleared.push(flow), 1_000),
		);
		expect(opened).toMatchObject({ invitationId: "fresh", handoffFailed: false });
		expect(cleared).toEqual([opened.flow]);
		expect([...storage.values.keys()]).toEqual([
			`gateweave.agents.pendingInvitation.${opened.flow}`,
		]);
	});

	it("keeps parallel invitation flows apart", () => {
		const storage = memoryStorage();
		const first = invitation(openInvitationLink("#first", undefined, storage, () => {}, 1_000));
		const second = invitation(openInvitationLink("#second", undefined, storage, () => {}, 1_000));
		expect(first.flow).not.toBe(second.flow);
		expect(
			invitation(openInvitationLink("", first.flow, storage, () => {}, 1_001)).invitationId,
		).toBe("first");
		expect(
			invitation(openInvitationLink("", second.flow, storage, () => {}, 1_001)).invitationId,
		).toBe("second");
	});

	it("moves a legacy single-entry handoff behind its own flow", () => {
		const storage = memoryStorage();
		storage.setItem(
			"gateweave.agents.pendingInvitation",
			JSON.stringify({ id: "legacy", expiresAt: 2_000 }),
		);
		const cleared: (string | undefined)[] = [];
		const opened = invitation(
			openInvitationLink("", undefined, storage, (flow) => cleared.push(flow), 1_000),
		);
		expect(opened.invitationId).toBe("legacy");
		expect(cleared).toEqual([opened.flow]);
		expect(storage.values.has("gateweave.agents.pendingInvitation")).toBe(false);
		const moved = storage.values.get(`gateweave.agents.pendingInvitation.${opened.flow}`);
		expect(moved ? JSON.parse(moved) : undefined).toEqual({ id: "legacy", expiresAt: 2_000 });
	});

	it("keeps the legacy record and deadline when its move cannot be written", () => {
		const storage = memoryStorage();
		const original = JSON.stringify({ id: "legacy", expiresAt: 2_000 });
		storage.setItem("gateweave.agents.pendingInvitation", original);
		const write = storage.setItem;
		storage.setItem = (key: string, value: string) => {
			if (key.startsWith("gateweave.agents.pendingInvitation.")) throw new Error("full");
			write(key, value);
		};
		const cleared: (string | undefined)[] = [];
		const opened = invitation(
			openInvitationLink("", undefined, storage, (flow) => cleared.push(flow), 1_000),
		);
		expect(opened).toMatchObject({ invitationId: "legacy", flow: undefined, handoffFailed: true });
		expect(cleared).toEqual([undefined]);
		expect(storage.values.get("gateweave.agents.pendingInvitation")).toBe(original);
		expect(
			[...storage.values.keys()].some((key) =>
				key.startsWith("gateweave.agents.pendingInvitation."),
			),
		).toBe(false);
		const reloaded = invitation(openInvitationLink("", undefined, storage, () => {}, 1_001));
		expect(reloaded).toMatchObject({
			invitationId: "legacy",
			flow: undefined,
			handoffFailed: true,
		});
	});

	it("keeps a fresh fragment's flow when storage refuses its write", () => {
		const storage = memoryStorage();
		storage.setItem(
			"gateweave.agents.pendingInvitation",
			JSON.stringify({ id: "unrelated", expiresAt: 2_000 }),
		);
		const write = storage.setItem;
		storage.setItem = (key: string, value: string) => {
			if (key.startsWith("gateweave.agents.pendingInvitation.")) throw new Error("full");
			write(key, value);
		};
		const cleared: (string | undefined)[] = [];
		const opened = invitation(
			openInvitationLink("#fresh", undefined, storage, (flow) => cleared.push(flow), 1_000),
		);
		expect(opened).toMatchObject({ invitationId: "fresh", handoffFailed: true });
		expect(opened.flow).toEqual(expect.any(String));
		expect(cleared).toEqual([opened.flow]);
		expect(openInvitationLink("", opened.flow, storage, () => {}, 1_001)).toEqual({
			kind: "missing",
		});
	});

	it("prunes expired invitation keys without touching live sibling flows", () => {
		const storage = memoryStorage();
		const live = invitation(openInvitationLink("#live", undefined, storage, () => {}, 1_000));
		const liveKey = `gateweave.agents.pendingInvitation.${live.flow}`;
		const liveValue = storage.values.get(liveKey);
		storage.setItem(
			"gateweave.agents.pendingInvitation.abandoned",
			JSON.stringify({ id: "expired", expiresAt: 999 }),
		);
		storage.setItem("unrelated", JSON.stringify({ id: "expired", expiresAt: 999 }));
		invitation(openInvitationLink("#fresh", undefined, storage, () => {}, 1_000));
		expect(storage.values.has("gateweave.agents.pendingInvitation.abandoned")).toBe(false);
		expect(storage.values.get(liveKey)).toBe(liveValue);
		expect(storage.values.has("unrelated")).toBe(true);
	});

	it("keeps a missing fragment neutral and does not rewrite the address", () => {
		let clears = 0;
		expect(openInvitationLink("", undefined, memoryStorage(), () => clears++)).toEqual({
			kind: "missing",
		});
		expect(clears).toBe(0);
	});

	it("clears a malformed fragment and only its own stored fallback", () => {
		const storage = memoryStorage();
		const first = invitation(openInvitationLink("#first", undefined, storage, () => {}, 1_000));
		const second = invitation(openInvitationLink("#second", undefined, storage, () => {}, 1_000));
		let clears = 0;
		expect(openInvitationLink("#a/b", first.flow, storage, () => clears++, 1_001)).toEqual({
			kind: "malformed",
		});
		expect(clears).toBe(1);
		expect(storage.values.has(`gateweave.agents.pendingInvitation.${first.flow}`)).toBe(false);
		expect(storage.values.has(`gateweave.agents.pendingInvitation.${second.flow}`)).toBe(true);
	});

	it("keeps the in-memory id when storage refuses the handoff", () => {
		const blocked = {
			getItem: () => {
				throw new Error("blocked");
			},
			setItem: () => {
				throw new Error("blocked");
			},
			removeItem: () => {
				throw new Error("blocked");
			},
		};
		let clears = 0;
		const opened = invitation(openInvitationLink("#fresh", undefined, blocked, () => clears++));
		expect(opened).toMatchObject({ invitationId: "fresh", handoffFailed: true });
		expect(clears).toBe(1);
	});
});
