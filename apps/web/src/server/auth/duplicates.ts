import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import type { Database } from "../db";
import { schema } from "../db";
import { DatabaseError } from "../db/query-failure";

// The library reads and then writes, so of two requests at once both find nothing. The unique
// indexes of migrations/0020_one_of_each.sql refuse the second write, and this says what that
// means to the person, in place of a fault of the server.

const REFUSED = [
	{
		model: "invitation",
		columns: "invitation.organization_id, invitation.email",
		code: "INVITATION_ALREADY_PENDING",
		message: "An invitation to this address was just made. It is on its way.",
	},
	{
		model: "member",
		columns: "member.organization_id, member.user_id",
		code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION",
		message: "User is already a member of this organization",
	},
] as const;

/** Better Auth's Drizzle adapter, with a refused twin answered as a conflict. */
export function databaseAdapter(db: Database) {
	const adapter = drizzleAdapter(db, { provider: "sqlite", schema });
	return (...options: Parameters<typeof adapter>) => {
		const made = adapter(...options);
		const unguarded = made.create;
		const create: typeof made.create = async (data) => {
			try {
				return await unguarded(data);
			} catch (error) {
				const refused =
					error instanceof DatabaseError
						? REFUSED.find(
								({ model, columns }) =>
									model === data.model &&
									error.kind.includes(`UNIQUE constraint failed: ${columns}`),
							)
						: undefined;
				if (!refused) throw error;
				const { code, message } = refused;
				throw APIError.from("CONFLICT", { code, message });
			}
		};
		// Changed in place: the library's transactions hand this same object to their work, and a
		// copy would leave the member an invitation makes outside the guard.
		made.create = create;
		return made;
	};
}
