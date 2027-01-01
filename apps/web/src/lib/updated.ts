/**
 * What a page opened before a release meets afterwards: a script or style file that is gone, or a
 * server function this server no longer has. Both are cured by loading the page again.
 */
export const UPDATED = "Agents was updated. Reload the page to go on.";

/** The server's answer to a call of a function it does not have. Nothing has run. */
export function isRemovedFunction(error: unknown): boolean {
	return error instanceof Error && error.message.includes("Server function info not found");
}

/** How Chrome, Firefox and Safari say that a script file did not load, and Vite a style file. */
const MISSING_FILE =
	/^(Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS)/;

export function isFromBeforeRelease(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return error.message === UPDATED || isRemovedFunction(error) || MISSING_FILE.test(error.message);
}

const RELOADED = "agents:reloaded-for";

/**
 * True once per build: the page may then load itself again. A build that already did is not
 * reloaded a second time, so this can never loop; without storage it never reloads by itself.
 */
export function mayReload(build: string, storage: () => Storage = () => sessionStorage): boolean {
	try {
		if (storage().getItem(RELOADED) === build) return false;
		storage().setItem(RELOADED, build);
		return true;
	} catch {
		return false;
	}
}
