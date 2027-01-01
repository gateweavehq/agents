/**
 * Text being written, kept in this browser tab so that loading the page again does not lose it.
 * Every key carries the person's id, and signing out removes them all.
 */
const PREFIX = "agents:text:";

export const keptKey = (userId: string, place: string) => `${PREFIX}${userId}:${place}`;

export function readKept(key: string): string {
	try {
		return sessionStorage.getItem(key) ?? "";
	} catch {
		return "";
	}
}

/** Nothing written removes what was kept, as sending does. */
export function keepText(key: string, text: string): void {
	try {
		if (text) sessionStorage.setItem(key, text);
		else sessionStorage.removeItem(key);
	} catch {
		// No storage, or none left: the text stays on the page only.
	}
}

export function clearKeptText(): void {
	try {
		for (const key of Object.keys(sessionStorage)) {
			if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
		}
	} catch {
		// Nothing was kept.
	}
}
