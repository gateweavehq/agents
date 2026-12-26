import {
	registryRowId as id,
	type NewTeamInput,
	newTeamInput,
	type Team,
	type TeamDetail,
	type TeamEntry,
	type TeamGraphInput,
	type TeamInput,
	teamGraphInput,
	teamInput,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import type { Db } from "./state";
import { createTeam, deleteTeam, getTeam, listTeams, setTeamGraph, updateTeam } from "./teams";
import { deleteTeamTriggers } from "./triggers";

type Write = <T>(fn: () => T) => T;

/** The team RPC area of one registry: reads, validation and synchronous writes. */
export class RegistryTeams {
	readonly #db: Db;
	readonly #write: Write;

	constructor({ db, write }: { db: Db; write: Write }) {
		this.#db = db;
		this.#write = write;
	}

	list(): TeamEntry[] {
		return listTeams(this.#db);
	}

	get(teamId: string): TeamDetail | null {
		return getTeam(this.#db, zodParse(id, teamId));
	}

	create(input: NewTeamInput): Team {
		const data = zodParse(newTeamInput, input);
		return this.#write(() => createTeam(this.#db, data, Date.now()));
	}

	update(teamId: string, input: TeamInput): Team | null {
		const data = zodParse(teamInput, input);
		return this.#write(() => updateTeam(this.#db, zodParse(id, teamId), data, Date.now()));
	}

	/** Deletes a team with its triggers. */
	delete(teamId: string): boolean {
		const team = zodParse(id, teamId);
		return this.#write(() => {
			const deleted = deleteTeam(this.#db, team);
			if (deleted) deleteTeamTriggers(this.#db, team);
			return deleted;
		});
	}

	/** Gives a team these members, edges and lead, checked against the rules in `teams.ts`. */
	setGraph(teamId: string, graph: TeamGraphInput): Team | null {
		const team = zodParse(id, teamId);
		const data = zodParse(teamGraphInput, graph);
		return this.#write(() => setTeamGraph(this.#db, team, data, Date.now()));
	}
}
