// How many test servers a run has, and which one belongs to the worker that asks.
import { resolve } from "node:path";
import { serverPort, stateFolder, workerCount, workerIndex } from "./own-servers.ts";

export const ROOT = resolve(import.meta.dirname, "..");

// Port 4722 keeps clear of `bun run dev` (4720). AGENTS_E2E_PORT moves it, so two checkouts can run
// the tests at once. The next workers' servers are at 4822, 4922 and so on.
export const BASE_PORT = Number(process.env.AGENTS_E2E_PORT) || 4722;

/** AGENTS_E2E_WORKERS overrides what the machine is given. */
export const WORKERS = workerCount("AGENTS_E2E_WORKERS");

/** This worker's own server, and where it keeps its data. */
export const PORT = serverPort(BASE_PORT, workerIndex(WORKERS));
export const STATE = stateFolder(ROOT, PORT);
