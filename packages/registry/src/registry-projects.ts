import {
	registryRowId as id,
	type Project,
	type ProjectDetail,
	type ProjectInput,
	type ProjectPatch,
	projectInput,
	projectPatch,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { createProject, deleteProject, setProjectRepositories, updateProject } from "./projects";
import { getProject, listProjects } from "./queries";
import { rowIds } from "./registry-keys";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

/** The project RPC area of one registry: reads, validation and synchronous writes. */
export class RegistryProjects {
	readonly #db: Db;
	readonly #write: Write;

	constructor({ db, write }: { db: Db; write: Write }) {
		this.#db = db;
		this.#write = write;
	}

	list(): Project[] {
		return listProjects(this.#db);
	}

	get(projectId: string): ProjectDetail | null {
		return getProject(this.#db, zodParse(id, projectId));
	}

	create(input: ProjectInput): Project {
		const data = zodParse(projectInput, input);
		return this.#write(() => createProject(this.#db, data, Date.now()));
	}

	update(projectId: string, patch: ProjectPatch): Project | null {
		const data = zodParse(projectPatch, patch);
		return this.#write(() => updateProject(this.#db, zodParse(id, projectId), data, Date.now()));
	}

	delete(projectId: string): boolean {
		return this.#write(() => deleteProject(this.#db, zodParse(id, projectId)));
	}

	setRepositories(projectId: string, repositoryIds: string[]): Project | null {
		const project = zodParse(id, projectId);
		const repositories = zodParse(rowIds, repositoryIds);
		return this.#write(() => setProjectRepositories(this.#db, project, repositories, Date.now()));
	}
}
