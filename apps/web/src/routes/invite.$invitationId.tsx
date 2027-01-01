import { createFileRoute } from "@tanstack/react-router";
import { InvitationResult } from "#/components/invitation-page";
import { previewInvitation } from "#/lib/members";
import { getLegalLinks } from "#/lib/session";
import { titleMeta, useDocumentTitle } from "#/lib/title";

export const Route = createFileRoute("/invite/$invitationId")({
	loader: async ({ params }) => {
		const [preview, legal] = await Promise.all([
			previewInvitation({ data: params.invitationId }),
			getLegalLinks(),
		]);
		return { ...preview, legal };
	},
	head: () => ({ meta: [titleMeta("Invitation")] }),
	component: LegacyInvitePage,
});

/** Existing invitation links keep working until their invitations expire. New links use `/invite#id`. */
function LegacyInvitePage() {
	useDocumentTitle("Invitation");
	const { invitationId } = Route.useParams();
	const { legal, ...preview } = Route.useLoaderData();
	return (
		<InvitationResult
			invitationId={invitationId}
			preview={preview}
			legal={legal}
			returnTo={`/invite/${invitationId}`}
		/>
	);
}
