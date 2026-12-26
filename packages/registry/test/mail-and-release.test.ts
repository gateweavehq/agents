import { mailIngressPin, releasePilotScope } from "@gateweave/agents-model";
import * as v from "valibot";
import { expect, it } from "vitest";
import { projectMailIngress } from "../src/mail-ingress";
import cases from "./mail-and-release.cases.json" with { type: "json" };
import { BODIES, MAIL_NOW, MAIL_PIN, PINS, SCOPES } from "./mail-and-release.corpus";

const read = (r: { success: boolean; output?: unknown }) =>
	r.success ? { taken: r.output ?? null } : { taken: false };

// mail-and-release.cases.json holds what zod made of each before the move (AGT-391): only the
// decision and the value are read here, never words.
it("takes a Mail pin, a release scope and a Mail delivery as zod did", () => {
	const answers = {
		pins: PINS.map((pin) => read(v.safeParse(v.optional(mailIngressPin), pin))),
		scopes: SCOPES.map((scope) => read(v.safeParse(releasePilotScope, scope))),
		bodies: BODIES.map((raw) => projectMailIngress(raw, MAIL_PIN, MAIL_NOW)),
	};
	expect(JSON.parse(JSON.stringify(answers))).toEqual(cases);
});
