import {
	registryId as id,
	type Project,
	type ProjectDetail,
	type ProjectInput,
	type ProjectPatch,
	projectInput,
	projectPatch,
} from "@gateweave/agents-model";
import { z } from "zod";
import { createProject, deleteProject, setProjectRepositories, updateProject } from "./projects";
import { getProject, listProjects } from "./queries";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

const ids = z.array(id).max(1000);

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
		return getProject(this.#db, id.parse(projectId));
	}

	create(input: ProjectInput): Project {
		const data = projectInput.parse(input);
		return this.#write(() => createProject(this.#db, data, Date.now()));
	}

	update(projectId: string, patch: ProjectPatch): Project | null {
		const data = projectPatch.parse(patch);
		return this.#write(() => updateProject(this.#db, id.parse(projectId), data, Date.now()));
	}

	delete(projectId: string): boolean {
		return this.#write(() => deleteProject(this.#db, id.parse(projectId)));
	}

	setRepositories(projectId: string, repositoryIds: string[]): Project | null {
		const project = id.parse(projectId);
		const repositories = ids.parse(repositoryIds);
		return this.#write(() => setProjectRepositories(this.#db, project, repositories, Date.now()));
	}
}
