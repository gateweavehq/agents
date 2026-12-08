import { describe, expect, it } from "vitest";
import { mcpCallsLedgerKey } from "./mcp-calls";

const loaded = { everyone: true, loaderId: "loader-1" };

describe("mcpCallsLedgerKey", () => {
	it("changes when client navigation changes the workspace", () => {
		expect(mcpCallsLedgerKey("alpha", loaded)).not.toBe(mcpCallsLedgerKey("beta", loaded));
	});

	it("changes when membership visibility changes", () => {
		expect(mcpCallsLedgerKey("alpha", loaded)).not.toBe(
			mcpCallsLedgerKey("alpha", { ...loaded, everyone: false }),
		);
	});

	it("changes with the loader identity so a fresh result cannot reuse rows or paging", () => {
		expect(mcpCallsLedgerKey("alpha", loaded)).not.toBe(
			mcpCallsLedgerKey("alpha", { ...loaded, loaderId: "loader-2" }),
		);
	});
});
