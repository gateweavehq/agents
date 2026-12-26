import * as v from "valibot";

/**
 * A part of a page's address that is dropped, never refused, when it is not what it should be, as
 * zod's `.optional().catch(undefined)` did, so a hand-edited link still opens the page.
 */
export const optionalOrDropped = <T extends v.GenericSchema>(schema: T) =>
	v.fallback(v.optional(schema), undefined);
