export function DerivedKeyNotice({ hasDerivedValues }: { hasDerivedValues: boolean }) {
	if (!hasDerivedValues) return null;
	return (
		<p role="status" className="rounded-lg border border-amber-500/40 p-3 text-sm">
			This workspace still has values encrypted using BETTER_AUTH_SECRET. Changing
			BETTER_AUTH_SECRET while they still depend on it makes them unreadable. Keep the current
			BETTER_AUTH_SECRET until this notice disappears. If you set SECRETS_KEY, use or replace the
			stored values so they can be encrypted with it.
		</p>
	);
}
