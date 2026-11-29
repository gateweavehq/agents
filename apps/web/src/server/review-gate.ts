import { REVIEW_GATE, type ReviewGatePass } from "@gateweave/agents-model";

/** The setting that closes the gate on one deployment. Only the exact value `1` counts. */
export const REVIEW_GATE_SETTING = "REVIEW_GATE_UNPASSED";

/**
 * The replay gate this deployment goes by: the recorded one, unless the deployment's setting
 * closes it. The setting can only close the gate, never open it.
 */
export function deploymentReviewGate(env: { REVIEW_GATE_UNPASSED?: string }): {
	passed: ReviewGatePass | null;
	closedBySetting: boolean;
} {
	if (env.REVIEW_GATE_UNPASSED === "1") return { passed: null, closedBySetting: true };
	return { passed: REVIEW_GATE.passed, closedBySetting: false };
}
