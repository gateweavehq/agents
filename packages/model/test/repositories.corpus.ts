/**
 * Repositories as GitHub's and GitLab's answers give them to the registry, one at a time and in
 * the lists it syncs. What zod's repositoryInput, and the registry's two lists of it, made of each
 * (their problems, or the value kept) was recorded on the parent of the commit that added this
 * file (AGT-391) in repositories.cases.json, in this order.
 */
import { REPOSITORY_PROVIDERS } from "../src/vocabulary";

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
const around = (n: number) => [text(n - 1), text(n), text(n + 1)];
/** Texts of 0, 1 and around `most` characters, a padded one, and values of another type. */
const sized = (most: number) => ["", "x", " ", "  x  ", ...around(most), ...OTHER];

export const PROVIDERS: readonly unknown[] = [
	...REPOSITORY_PROVIDERS,
	"GitHub",
	"bitbucket",
	"",
	...OTHER,
];
const page = "https://gitlab.example.com/";
export const WEB_URLS: readonly unknown[] = [
	"https://gitlab.com/acme/app",
	"HTTPS://GitLab.com/acme/app",
	"https://gitlab.com/acme/app/",
	"  https://gitlab.com/acme/app  ",
	"\u00a0https://gitlab.com/acme/app\u2028",
	"\thttps://gitlab.com/acme/app\n",
	` https://gitlab.example.com/${text(1000 - page.length)} `,
	` http://gitlab.example.com/${text(990)} `,
	// A link of another protocol, kept trimmed, so its length is not over.
	` http://gitlab.example.com/${text(973)} `,
	"https://gitlab.com/a%20b/app",
	"https://user:pass@gitlab.com/acme/app",
	"https://gitlab.com/acme/app?x=1#top",
	"https://gitlab.com:8443/acme/app",
	"https://[::1]/acme",
	"https://xn--n3h.example/app",
	"https://gitlab.com/ü/app",
	"https:gitlab.com/acme",
	"https://",
	"http://gitlab.com/acme/app",
	"ftp://gitlab.com/acme",
	"javascript:alert(1)",
	"mailto:a@b.c",
	"gitlab.com/acme/app",
	"/acme/app",
	"",
	"   ",
	// No link, so zod kept the spaces and its length is over.
	` ${text(999)} `,
	`${page}${text(1000 - page.length - 1)}`,
	`${page}${text(1000 - page.length)}`,
	`${page}${text(1000 - page.length + 1)}`,
	`http://gitlab.example.com/${text(1000)}`,
	text(1001),
	null,
	...OTHER,
	// Tabs and line breaks inside a link: zod dropped them from the link it kept, and measured it
	// without them; it kept them in a text that was no link, and in a link of another protocol it
	// refused, it measured that without them too.
	"https://gitlab.com/acme/a\nb",
	"https://gitlab.com/a\tb\rc",
	" https://gitlab.com/acme/\r\napp\t ",
	"https://gitlab.com/acme/\u000bapp",
	"https://gitlab.com/acme/\u0000app",
	"not a\nlink",
	`${page}${text(1000 - page.length)}\n\t`,
	`${page}${text(1000 - page.length - 2)}\n\n\n\n`,
	`http://gitlab.example.com/${text(973)}\n\n`,
	`http://gitlab.example.com/${text(974)}\n\n`,
	`not a link${text(990)}\n`,
];

export const goodRepository = () => ({
	provider: "github",
	externalId: "123",
	installationId: "i-1",
	owner: "acme",
	name: "app",
	defaultBranch: "main",
	private: false,
});

/** Each pool item in an otherwise good repository, each key left out, a key not named, then the whole value replaced. */
export function repositories(): unknown[] {
	const pools: Record<string, readonly unknown[]> = {
		provider: PROVIDERS,
		externalId: sized(100),
		installationId: sized(100),
		owner: sized(255),
		name: sized(255),
		webUrl: WEB_URLS,
		defaultBranch: sized(255),
		private: [true, false, "true", 0, ...OTHER],
	};
	const out: unknown[] = [
		goodRepository(),
		{ ...goodRepository(), provider: "gitlab", webUrl: "https://gitlab.com/acme/app" },
	];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...goodRepository(), [key]: item });
	}
	for (const key of Object.keys(goodRepository())) {
		const value: Record<string, unknown> = goodRepository();
		delete value[key];
		out.push(value);
	}
	out.push({ ...goodRepository(), extra: "kept out" });
	out.push({
		provider: "",
		externalId: "",
		installationId: "",
		owner: "",
		name: "",
		webUrl: "",
		defaultBranch: "",
		private: "",
	});
	out.push(...OTHER);
	return out;
}

/** `n` repositories of installation `installationId`, externalId 1 to n. */
const many = (n: number, installationId = "i-1") =>
	Array.from({ length: n }, (_, i) => ({
		...goodRepository(),
		externalId: `${i + 1}`,
		installationId,
	}));

/** Lists for the registry's sync (at most 1,000) and for one installation, "i-1" (at most 5,000). */
export function repositoryLists(): unknown[] {
	return [
		[],
		[goodRepository()],
		many(1000),
		many(1001),
		many(5000),
		many(5001),
		[goodRepository(), { ...goodRepository(), installationId: "i-2" }],
		[
			{ ...goodRepository(), installationId: "i-2" },
			{ ...goodRepository(), installationId: "i-3" },
		],
		// A repository of another installation with a problem of its own, and one with only a wrong type.
		[{ ...goodRepository(), installationId: "i-2", owner: "" }],
		[{ ...goodRepository(), installationId: "i-2", private: "no" }],
		[{ ...goodRepository(), installationId: "i-2", webUrl: "http://gitlab.com" }],
		[{ ...goodRepository(), installationId: text(101) }],
		[...many(1000, "i-2"), { ...goodRepository(), owner: "" }],
		[goodRepository(), null, "repository"],
		goodRepository(),
		...OTHER,
	];
}

export type RepositoriesCase = { schema: "repository" | "sync" | "installation"; value: unknown };

export function repositoriesCases(): RepositoriesCase[] {
	return [
		...repositories().map((value) => ({ schema: "repository" as const, value })),
		...repositoryLists().map((value) => ({ schema: "sync" as const, value })),
		...repositoryLists().map((value) => ({ schema: "installation" as const, value })),
	];
}
