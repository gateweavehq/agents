import type { ProviderRefusal } from "@gateweave/agents-model";
import type { TrackRefusal } from "./track-reports";

export type TurnRefusal = ProviderRefusal & {
	trackReason?: TrackRefusal;
	trackDetail?: string;
};

export function refused(
	message: string,
	trackReason?: TrackRefusal,
	trackDetail?: string,
): TurnRefusal {
	return {
		status: "refused",
		message,
		...(trackReason && { trackReason }),
		...(trackDetail && { trackDetail }),
	};
}
