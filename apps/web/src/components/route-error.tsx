import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { Button } from "#/components/ui/button";
import { Notice } from "#/components/workspace/notice";
import { referenceIn } from "#/lib/error-reference";
import { isFromBeforeRelease, mayReload, UPDATED } from "#/lib/updated";

/**
 * What a page shows when it fails to load, with a retry. Never the error's own message: it comes
 * from the server, and what failed there may have put anything in it, as a failed database query
 * once put its statement and values. A reference, if the failure has one, is shown so
 * that whoever runs the server can find it in the log.
 */
export function RouteError({ error }: ErrorComponentProps) {
	// A page from before a release: asking the router again would ask for the same missing file.
	const outdated = isFromBeforeRelease(error);
	const router = useRouter();
	const reference = referenceIn(error);
	// The page did not load, so nothing typed here is lost by loading it anew. Once per build.
	useEffect(() => {
		if (outdated && mayReload(import.meta.env.VITE_BUILD_ID ?? "dev")) window.location.reload();
	}, [outdated]);
	if (outdated) {
		return (
			<Notice
				title="Agents was updated"
				action={
					<Button variant="outline" onClick={() => window.location.reload()}>
						Reload
					</Button>
				}
			>
				{UPDATED}
			</Notice>
		);
	}
	return (
		<Notice
			title="Something went wrong"
			action={
				<Button variant="outline" onClick={() => void router.invalidate()}>
					Try again
				</Button>
			}
		>
			This page could not be loaded.
			{reference && (
				<>
					{" "}
					If it keeps happening, whoever runs this server can find it in the log under the reference{" "}
					<code>{reference}</code>.
				</>
			)}
		</Notice>
	);
}
