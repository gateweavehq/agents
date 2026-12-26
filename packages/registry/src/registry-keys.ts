/**
 * The keys the registry is handed from outside: an installation, a connection, a repository's id
 * on its provider. Read through `zodParse`, so a refusal still says what zod said (AGT-391).
 */
import { registryRowId } from "@gateweave/agents-model";
import { array, maxLength, minLength, pipe, string } from "@gateweave/agents-model/schema";

/** An installation, a connection or a repository's external id where a stored one is matched. */
export const registryKey = pipe(string(), minLength(1), maxLength(100));

/** A repository's external id where a pull request is queued for reconciliation: no upper bound. */
export const externalRepositoryId = pipe(string(), minLength(1));

/** Up to 1,000 row ids, as projects and scans are handed repositories. */
export const rowIds = pipe(array(registryRowId), maxLength(1000));
