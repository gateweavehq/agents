import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import { Notice } from "#/components/workspace/notice";
import { referenceIn } from "#/lib/error-reference";
import type { LegalLinks } from "#/lib/legal";
import { getLegalLinks } from "#/lib/session";
import { isFromBeforeRelease, mayReload, UPDATED } from "#/lib/updated";

/**
 * The way to whoever runs this server, which their legal notice names. Nothing where a deployment
 * has none. `lead` says what for.
 */
export function ContactLink({ links, lead }: { links: LegalLinks | undefined; lead: ReactNode }) {
	if (!links?.notice) return null;
	return (
		<p className="text-sm text-muted-foreground">
			{lead}, see its{" "}
			<a
				href={links.notice}
				target="_blank"
				rel="noreferrer"
				className="underline underline-offset-4"
			>
				legal notice
			</a>
			.
		</p>
	);
}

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
	const [legal, setLegal] = useState<LegalLinks>();
	// Asked only now that something failed. If this fails too, the page says what it said before.
	useEffect(() => {
		if (!outdated) void getLegalLinks().then(setLegal, () => {});
	}, [outdated]);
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
			<ContactLink links={legal} lead="To reach whoever runs this server" />
		</Notice>
	);
}
