import { z } from "zod";

export const positiveNumber = z.number().int().positive().safe();
export const providerId = positiveNumber.transform(String);
export const providerRepository = z.object({ id: providerId });
