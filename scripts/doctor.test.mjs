import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..");
const wanted = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).packageManager.split(
	"@",
)[1];
const [major, minor] = wanted.split(".").map(Number);

/** What the doctor says with a `bun` on the path that reports `version`. */
function doctor(version) {
	const folder = mkdtempSync(join(tmpdir(), "doctor-"));
	try {
		writeFileSync(join(folder, "bun"), `#!/bin/sh\necho ${version}\n`);
		chmodSync(join(folder, "bun"), 0o755);
		writeFileSync(join(folder, "bun.cmd"), `@echo ${version}\r\n`);
		return spawnSync(process.execPath, [join(root, "scripts/doctor.mjs")], {
			encoding: "utf8",
			env: { ...process.env, PATH: `${folder}${delimiter}${process.env.PATH}` },
		}).stdout;
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

test("any patch of the wanted Bun passes", () => {
	const version = `${major}.${minor}.9`;
	assert.doesNotMatch(doctor(version), new RegExp(`FAIL  Bun ${version}`));
});

test("another minor version is told a command that works", () => {
	const said = doctor(`${major}.${minor + 1}.0`);
	assert.match(said, /FAIL {2}Bun/);
	assert.ok(said.includes(`bash -s "bun-v${wanted}"`), said);
});
