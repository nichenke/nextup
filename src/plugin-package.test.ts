import { describe, expect, test } from "bun:test";
import { spawnSync } from "bun";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (...parts: string[]): string => readFileSync(join(root, ...parts), "utf8");
const skill = (): string => read("skills", "nextup", "SKILL.md");

/**
 * The three manifest fields this suite asserts on. A manifest carrying more is still valid, and these
 * are `unknown` rather than `string` because `JSON.parse` of a file on disk promises neither.
 */
type PluginManifest = { name?: unknown; version?: unknown; description?: unknown };

const manifest = (): PluginManifest => JSON.parse(read(".claude-plugin", "plugin.json")) as PluginManifest;

/**
 * The manifest's description, or a failure naming what was there instead.
 *
 * Narrowed rather than coerced: `String(undefined)` is `"undefined"`, whose `typeof` is `"string"`, so
 * coercing here would let a manifest that had lost its description satisfy the assertion that it has
 * one.
 */
const description = (): string => {
	const value = manifest().description;
	if (typeof value !== "string") throw new Error(`plugin.json description is ${typeof value}, not a string`);
	return value;
};

/**
 * Every line of the command file that names the entry point, trimmed of indentation and of a block
 * quote's `> `.
 *
 * Keyed on the entry point rather than on the markdown around it: a session reads the raw file, not
 * the rendering, so every fence grammar leaves somewhere an invocation still reads as runnable.
 *
 * The cost is that this file cannot mention `nextup.ts` in prose without failing the list below, which
 * is the direction to fail in. A fenced sample of the tool's own output is unaffected -- the output
 * names the session command, not this entry point.
 */
const entryPointLines = (markdown: string): string[] =>
	markdown
		.split("\n")
		.map((line) => line.trim().replace(/^>\s*/, ""))
		.filter((line) => line.includes("nextup.ts"));

/** What sits between the first two `---` lines, or null where the file opens without a block. */
const frontmatter = (markdown: string): string | null => {
	const match = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
	return match === null ? null : match[1]!;
};

describe("the repository ships an invokable plugin", () => {
	test("plugin.json parses and names the plugin", () => {
		const { name, version } = manifest();
		expect(name).toBe("nextup");
		expect(typeof version).toBe("string");
		expect(typeof description()).toBe("string");
	});

	// `claude plugin update` compares this version and nothing else, so an installed copy keeps whatever
	// it has until the number moves -- a fix shipped to the default branch without a bump reaches fresh
	// installs only, which is how issue 71's fix sat unreachable on every machine that already had it.
	test("the two manifests agree on the version", () => {
		const pkg = JSON.parse(read("package.json")) as { version?: unknown };
		expect(manifest().version).toBe(pkg.version);
	});

	test("the skill file is where Claude Code discovers plugin skills", () => {
		expect(existsSync(join(root, "skills", "nextup", "SKILL.md"))).toBe(true);
	});

	// Claude Code substitutes this exact token into the skill's markdown; it is not a shell variable, so
	// any suffixed spelling passes through untouched and expands to nothing. `${CLAUDE_PLUGIN_ROOT:?}`
	// shipped once and made the skill unrunnable (issue 71). Prose is rewritten too, so the token cannot
	// be written as documentation and a sentinel testing for it reads as tripped whenever it worked.
	test("the entry point is reached through the token that gets substituted", () => {
		expect(skill()).toContain('"${CLAUDE_PLUGIN_ROOT}/scripts/nextup.ts"');
		expect(skill()).not.toMatch(/\$\{CLAUDE_PLUGIN_ROOT[^}]/);
	});

	// Run rather than stat: a file that exists but does not parse is the same broken install as a
	// missing one, and `existsSync` cannot tell them apart.
	test("the entry point the command names runs", () => {
		const help = spawnSync(["bun", join(root, "scripts", "nextup.ts"), "--help"]);
		expect(help.stderr.toString()).toBe("");
		expect(help.exitCode).toBe(0);
		expect(help.stdout.toString()).toContain("usage: nextup");
	});

	// Asserted as the whole list rather than a flag at a time, so --force on either of these, or a
	// third invocation anywhere in the file, fails here. ADR-0038 has why neither may ship.
	test("the command ships two invocations: a preview that writes nothing and a start that names a ticket", () => {
		expect(entryPointLines(skill())).toEqual([
			'bun "${CLAUDE_PLUGIN_ROOT}/scripts/nextup.ts" --print-command',
			'bun "${CLAUDE_PLUGIN_ROOT}/scripts/nextup.ts" <ticket> --yes',
		]);
	});

	// Read out of the frontmatter rather than looked for in the file, because deleting the opening `---`
	// leaves every key as body prose that a substring test still finds -- and takes the description with
	// it. `disable-model-invocation` is the whole of what keeps a session from reaching this on its own
	// judgment, which is the decision ADR-0038 leaves open.
	test("the skill is declared, and is not model-invocable", () => {
		const block = frontmatter(skill());
		expect(block).not.toBeNull();
		expect(block).toMatch(/^disable-model-invocation: true$/m);
		expect(block).toMatch(/^description: \S/m);
	});
});

describe("what the plugin claims about itself", () => {
	test("no marketplace of its own: dispatch is the store", () => {
		expect(existsSync(join(root, ".claude-plugin", "marketplace.json"))).toBe(false);
	});

	// The `commands/` layout this started in answers only to `/nextup:nextup`; a plugin skill answers to
	// the bare `/nextup` too, and it is the layout the docs carry. Asserted so a move back would have to
	// be deliberate, and so an agent does not appear beside it unnoticed.
	test("one skill ships, and nothing else", () => {
		expect(existsSync(join(root, "commands"))).toBe(false);
		expect(existsSync(join(root, "agents"))).toBe(false);
		expect(readdirSync(join(root, "skills"))).toEqual(["nextup"]);
	});

	// claude.ai refuses to sync a plugin with a top-level bin/ and names no reason, while Claude Code
	// installs the same plugin without complaint.
	test("no top-level bin directory ships", () => {
		expect(existsSync(join(root, "bin"))).toBe(false);
	});

	test("the description promises no tracker without an adapter", () => {
		expect(description()).toContain("GitHub");
		expect(description()).not.toMatch(/GitLab|Jira/);
	});

	// Word-bounded: `toContain("gh")` is satisfied by "right", and `gh` is the prerequisite most worth
	// naming, since a missing one is caught at the read rather than by a probe.
	test("the description names the prerequisites a person has to have", () => {
		for (const prerequisite of ["bun", "gh", "cmux", "claude"]) {
			expect(description()).toMatch(new RegExp(`\\b${prerequisite}\\b`));
		}
		expect(description()).toContain("/implement");
	});
});
