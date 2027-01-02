import { describe, expect, it } from "vitest";
import { keepInstance } from "./instance";

function workflows(status?: string, failure = "instance.not_found") {
	const created: string[] = [];
	const made = {
		get: async () => {
			if (!status) throw new Error(failure);
			return { status: async () => ({ status }) };
		},
		create: async ({ id }: { id: string }) => {
			created.push(id);
		},
	} as unknown as Parameters<typeof keepInstance>[0];
	return { made, created };
}

describe("a run's instance", () => {
	it("is made for a queued run that has none, and is lost to one further on", async () => {
		const none = workflows();
		expect(await keepInstance(none.made, "w", { id: "run", state: "queued" })).toBe("kept");
		expect(none.created).toEqual(["run"]);
		expect(await keepInstance(none.made, "w", { id: "run", state: "running" })).toBe("lost");
	});

	it("is lost once it is over, not while it waits", async () => {
		const run = { id: "run", state: "waiting" } as const;
		expect(await keepInstance(workflows("waiting").made, "w", run)).toBe("kept");
		expect(await keepInstance(workflows("errored").made, "w", run)).toBe("lost");
	});

	it("is not taken for gone when it could not be asked for", async () => {
		const down = workflows(undefined, "Network connection lost");
		await expect(keepInstance(down.made, "w", { id: "run", state: "running" })).rejects.toThrow();
	});
});
