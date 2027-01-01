import { workspaceImportLimitsText } from "@gateweave/agents-model";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { WorkspaceImport } from "#/components/settings/workspace-import";
import { useMyRole, useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { isAdmin } from "#/lib/roles";
import { useDocumentTitle } from "#/lib/title";

export const Route = createFileRoute("/$workspace/settings/import")({
	component: ImportPage,
});

function ImportPage() {
	const workspace = useWorkspace();
	const role = useMyRole();
	const router = useRouter();
	useDocumentTitle("Import");

	// The server decides; this only spares a page that could do nothing.
	if (!workspace.exportEnabled || !isAdmin(role)) {
		return <Notice title="Import is not available here" />;
	}
	return (
		<section aria-labelledby="import-heading" className="space-y-4">
			<h2 id="import-heading" className="text-base font-semibold">
				Import a workspace file
			</h2>
			<p className="text-sm text-muted-foreground">
				Brings a downloaded workspace's agents, teams, setups, instructions, prompts, MCP servers
				and environment set names into this one, if it is still empty. The check writes nothing.
			</p>
			<p className="text-sm text-muted-foreground">{workspaceImportLimitsText()}</p>
			<WorkspaceImport
				key={workspace.id}
				slug={workspace.slug}
				onImported={() => void router.invalidate()}
			/>
			<p className="text-sm">
				<Link
					to="/$workspace/settings/workspace"
					params={{ workspace: workspace.slug }}
					className="underline underline-offset-4"
				>
					Back to workspace settings
				</Link>
			</p>
		</section>
	);
}
