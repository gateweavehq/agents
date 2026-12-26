import { z } from "zod";

// Agents' own code checks with Valibot. Zod is still on the page because `ai` and `agents` bring it,
// and its probe below is why this file imports it.
// Zod probes for `new Function` the first time an object schema needs it. A page's policy refuses
// that, which Zod handles, but the browser still reports a violation. A report should mean something
// went wrong, so turn the probe off. The policy means schemas could not be compiled here anyway.
z.config({ jitless: true });
