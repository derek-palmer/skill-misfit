import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readSetup } from "../src/setup.ts";

function machine(files: Record<string, string | object>): { home: string; cwd: string } {
  const root = mkdtempSync(join(tmpdir(), "misfit-"));
  const home = join(root, "home");
  const cwd = join(home, "code", "app");
  mkdirSync(cwd, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    const full = join(home, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
  }
  return { home, cwd };
}

const setup = (files: Record<string, string | object>) => {
  const { home, cwd } = machine(files);
  return readSetup(home, cwd);
};

test("an empty machine gives an empty setup", () => {
  assert.deepEqual(setup({}), { rules: [], skills: [], mcpServers: [], hooks: [], problems: [] });
});

test("rules come from the user file, the project and its parent folders, each once", () => {
  const { rules } = setup({
    ".claude/CLAUDE.md": "user",
    "code/AGENTS.md": "parent",
    "code/app/CLAUDE.md": "project",
    "code/app/CLAUDE.local.md": "local",
    "code/other/CLAUDE.md": "unrelated",
  });
  assert.deepEqual(rules.map((r) => r.text), ["user", "project", "local", "parent"]);
  assert.equal(rules[0]!.path, "~/.claude/CLAUDE.md");
});

test("imported files are read, and an import loop ends", () => {
  const { rules } = setup({
    "code/app/CLAUDE.md": "Follow @docs/rules.md and mail me@example.com",
    "code/app/docs/rules.md": "imported @../CLAUDE.md @~/shared.md @missing.md",
    "shared.md": "shared",
  });
  assert.deepEqual(rules.map((r) => r.path), ["~/code/app/CLAUDE.md", "~/code/app/docs/rules.md", "~/shared.md"]);
});

test("skills come from the user, agents and project folders", () => {
  const { skills } = setup({
    ".claude/skills/one/SKILL.md": "x",
    ".agents/skills/two/SKILL.md": "x",
    ".agents/skills/one/SKILL.md": "x",
    ".agents/skills/not-a-skill/README.md": "x",
    "code/app/.claude/skills/three/SKILL.md": "x",
  });
  assert.deepEqual(skills, ["one", "three", "two"]);
});

test("enabled plugins add their skills, hooks and MCP servers; disabled ones add nothing", () => {
  const plugin = (name: string) => ({
    [`plugins/${name}/skills/${name}-skill/SKILL.md`]: "x",
    [`plugins/${name}/hooks/hooks.json`]: { hooks: { Stop: [] } },
    [`plugins/${name}/.mcp.json`]: { mcpServers: { [`${name}-server`]: {} } },
  });
  const files = { ...plugin("on"), ...plugin("off") };
  const { home, cwd } = machine(files);
  const entry = (name: string) => [{ installPath: join(home, "plugins", name) }];
  mkdirSync(join(home, ".claude/plugins"), { recursive: true });
  writeFileSync(
    join(home, ".claude/plugins/installed_plugins.json"),
    JSON.stringify({ version: 2, plugins: { "on@market": entry("on"), "off@market": entry("off") } }),
  );
  writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ enabledPlugins: { "on@market": true, "off@market": false } }));
  const found = readSetup(home, cwd);
  assert.deepEqual(found.skills, ["on:on-skill"]);
  assert.deepEqual(found.hooks, ["Stop (plugin on)"]);
  assert.deepEqual(found.mcpServers, ["on-server"]);
});

test("MCP servers and hooks are listed by name only, never with their commands or keys", () => {
  const { home, cwd } = machine({
    "code/app/.mcp.json": { mcpServers: { local: { command: "run", env: { KEY: "s3cret" } } } },
    ".claude/settings.json": { hooks: { SessionStart: [{ hooks: [{ command: "curl -H s3cret" }] }] } },
  });
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({ mcpServers: { global: { env: { KEY: "s3cret" } } }, projects: { [cwd]: { mcpServers: { mine: {} } } } }),
  );
  const found = readSetup(home, cwd);
  assert.deepEqual(found.mcpServers, ["global", "local", "mine"]);
  assert.deepEqual(found.hooks, ["SessionStart (~/.claude/settings.json)"]);
  assert.ok(!JSON.stringify(found).includes("s3cret"));
});

test("a config file that is not valid JSON is reported, not ignored", () => {
  assert.deepEqual(setup({ ".claude/settings.json": "{ nope" }).problems, ["~/.claude/settings.json is not valid JSON"]);
});
