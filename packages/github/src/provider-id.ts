import { gtValue, integer, maxValue, object, pipe } from "@gateweave/agents-model/schema";
import * as v from "valibot";

/** zod's `z.number().int().positive().safe()`: `.safe()` checked the int's bound again, in the same words. */
export const positiveNumber = pipe(
	integer(),
	gtValue(0),
	maxValue(Number.MAX_SAFE_INTEGER, `Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`),
);
/** GitHub's numeric id, kept as text. */
export const providerId = pipe(positiveNumber, v.transform(String));
export const providerRepository = object({ id: providerId });
