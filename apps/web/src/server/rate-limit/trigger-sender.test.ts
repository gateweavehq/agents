import { expect, it, vi } from "vitest";

vi.mock("@gateweave/agents-registry", () => ({
	objectsIn: () => {
		throw new Error("no Durable Object here");
	},
}));
vi.mock("cloudflare:workers", () => ({ env: {}, DurableObject: class {} }));

const { limitTriggerRequests, triggerSender, TRIGGER_REQUESTS } = await import(".");

it("counts trigger senders by network: one IPv6 /64 is one sender (SEC-141)", () => {
	expect(triggerSender("2001:db8:1:2:aaaa::1")).toBe(triggerSender("2001:db8:1:2:bbbb::9"));
	expect(triggerSender("2001:db8:1:2::1")).not.toBe(triggerSender("2001:db8:1:3::1"));
	expect(triggerSender("203.0.113.7")).toBe("203.0.113.7");
	expect(triggerSender("worker:example.com")).toBe("worker:example.com");
});

it("refuses a sender that changes its address within the /64", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	// The clock stands still: as it runs, a place comes back every 33 ms.
	vi.spyOn(Date, "now").mockReturnValue(1_767_000_000_000);
	const most = TRIGGER_REQUESTS[0]?.max ?? 0;
	let allowed = 0;
	for (let n = 0; n <= most; n++) {
		if ((await limitTriggerRequests(`2001:db8:9:9::${(n + 1).toString(16)}`)).allowed) allowed++;
	}
	expect(allowed).toBe(most);
});
