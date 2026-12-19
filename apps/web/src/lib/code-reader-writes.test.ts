import { describe, expect, it } from "vitest";
import { grantWithAuthority, NOT_A_READER, openWithAuthority } from "./code-reader-writes";

const MOVED = "This repository's GitHub installation changed. Reload the page and try again.";

/**
 * A stand-in for the registry's side: which installation reaches the repository now, and the
 * grants. Like the registry, it refuses a write for another installation than the current one.
 */
function fakeRegistry(installationId: string) {
	const state = { current: installationId, openedAt: null as number | null };
	const grants = new Set<string>();
	const reached = (expected: string) => {
		if (state.current !== expected) throw new Error(MOVED);
	};
	return {
		state,
		grants,
		open: async (expected: string) => {
			reached(expected);
			state.openedAt = 1;
			return { repository: "acme/core" };
		},
		grant: (subject: string) => async (expected: string) => {
			reached(expected);
			grants.add(subject);
			return { grantId: "g-1" };
		},
		forget: async (subject: string) => {
			grants.delete(subject);
		},
	};
}

/** Authority over installation A only, and inventory moving the repository to B right after. */
function authorityOverAThenMove(registry: ReturnType<typeof fakeRegistry>, checked: string[]) {
	return async (installationId: string) => {
		checked.push(installationId);
		if (installationId !== "A") throw new Error("Only the person who connected it");
		registry.state.current = "B";
	};
}

describe("opening code and naming readers with sharing authority", () => {
	it("refuses to open when another installation reaches the repository after the check", async () => {
		const registry = fakeRegistry("A");
		const checked: string[] = [];
		const opened: string[] = [];
		await expect(
			openWithAuthority({
				reading: { installationId: "A", openedAt: null },
				authorize: authorityOverAThenMove(registry, checked),
				open: (installationId) => {
					opened.push(installationId);
					return registry.open(installationId);
				},
			}),
		).rejects.toThrow(MOVED);
		// The registry was told the installation whose authority was checked, and refused it.
		expect(checked).toEqual(["A"]);
		expect(opened).toEqual(["A"]);
		expect(registry.state.openedAt).toBeNull();
	});

	it("refuses to name a reader when another installation reaches the repository after the check", async () => {
		const registry = fakeRegistry("A");
		await expect(
			grantWithAuthority({
				reading: { installationId: "A", openedAt: 1 },
				subject: "agent:bot",
				authorize: authorityOverAThenMove(registry, []),
				vouch: async () => {},
				grant: registry.grant("agent:bot"),
				memberPresent: async () => true,
				forget: registry.forget,
			}),
		).rejects.toThrow(MOVED);
		expect(registry.grants.size).toBe(0);
	});

	it("opens and names readers when the installation stays the one checked", async () => {
		const registry = fakeRegistry("A");
		const authorize = async (installationId: string) => {
			if (installationId !== "A") throw new Error("Only the person who connected it");
		};
		expect(
			await openWithAuthority({
				reading: { installationId: "A", openedAt: null },
				authorize,
				open: registry.open,
			}),
		).toBe(true);
		// Already open: nothing to do, and nothing to log.
		expect(
			await openWithAuthority({
				reading: { installationId: "A", openedAt: 1 },
				authorize,
				open: registry.open,
			}),
		).toBe(false);
		await grantWithAuthority({
			reading: { installationId: "A", openedAt: 1 },
			subject: "member:m1",
			authorize,
			vouch: async () => {},
			grant: registry.grant("member:m1"),
			memberPresent: async () => true,
			forget: registry.forget,
		});
		expect([...registry.grants]).toEqual(["member:m1"]);
	});

	it("forgets a member removed between the membership check and the grant", async () => {
		const registry = fakeRegistry("A");
		const members = new Set(["m1"]);
		const forgotten: string[] = [];
		await expect(
			grantWithAuthority({
				reading: { installationId: "A", openedAt: 1 },
				subject: "member:m1",
				authorize: async () => {},
				vouch: async () => {
					if (!members.has("m1")) throw new Error(NOT_A_READER);
					// Removed now: the removal's forget runs before the grant lands.
					members.delete("m1");
					await registry.forget("member:m1");
				},
				grant: registry.grant("member:m1"),
				memberPresent: async (memberId) => members.has(memberId),
				forget: async (subject) => {
					forgotten.push(subject);
					await registry.forget(subject);
				},
			}),
		).rejects.toThrow(NOT_A_READER);
		expect(forgotten).toEqual(["member:m1"]);
		expect(registry.grants.size).toBe(0);
	});

	it("checks no membership row for an agent", async () => {
		const registry = fakeRegistry("A");
		await grantWithAuthority({
			reading: { installationId: "A", openedAt: 1 },
			subject: "agent:bot",
			authorize: async () => {},
			vouch: async () => {},
			grant: registry.grant("agent:bot"),
			memberPresent: async () => {
				throw new Error("an agent has no membership row");
			},
			forget: registry.forget,
		});
		expect([...registry.grants]).toEqual(["agent:bot"]);
	});

	it("refuses to name a reader on a closed repository, before any grant", async () => {
		const registry = fakeRegistry("A");
		await expect(
			grantWithAuthority({
				reading: { installationId: "A", openedAt: null },
				subject: "member:m1",
				authorize: async () => {},
				vouch: async () => {},
				grant: registry.grant("member:m1"),
				memberPresent: async () => true,
				forget: registry.forget,
			}),
		).rejects.toThrow("Open the repository's code first");
		expect(registry.grants.size).toBe(0);
	});
});
