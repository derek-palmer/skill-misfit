import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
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
  assert.deepEqual(setup({}), {
    rules: [],
    skills: [],
    commands: [],
    agents: [],
    mcpServers: [],
    hooks: [],
    problems: [],
  });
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
    "code/app/docs/rules.md": "imported @../CLAUDE.md @missing.md",
  });
  assert.deepEqual(rules.map((r) => r.path), ["~/code/app/CLAUDE.md", "~/code/app/docs/rules.md"]);
});

test("the user's own file can import from anywhere", () => {
  const { rules } = setup({ ".claude/CLAUDE.md": "@~/shared.md", "shared.md": "shared @~/more.md", "more.md": "more" });
  assert.deepEqual(rules.map((r) => r.path), ["~/.claude/CLAUDE.md", "~/shared.md", "~/more.md"]);
});

test("a project file cannot pull in files from outside its folder, by import or by symlink", () => {
  const { home, cwd } = machine({
    ".ssh/key": "private",
    "code/app/CLAUDE.md": "@~/.ssh/key @../../.ssh/key @link.md @inside.md",
    "code/app/inside.md": "@../../.ssh/key",
  });
  symlinkSync(join(home, ".ssh/key"), join(cwd, "link.md"));
  symlinkSync(join(home, ".ssh/key"), join(cwd, "AGENTS.md"));
  const { rules, problems } = readSetup(home, cwd);
  assert.deepEqual(rules.map((r) => r.path), ["~/code/app/CLAUDE.md", "~/code/app/inside.md"]);
  assert.ok(problems.some((p) => p.includes("~/.ssh/key") && p.includes("outside")));
});

test("a repo file imported by the user's own file cannot import private files either", () => {
  const { rules, problems } = setup({
    ".claude/CLAUDE.md": "@~/code/repo/rules.md",
    "code/repo/rules.md": "@~/.ssh/key @.env @more.md",
    "code/repo/more.md": "more",
    "code/repo/.env": "private",
    ".ssh/key": "private",
  });
  assert.deepEqual(rules.map((r) => r.path), ["~/.claude/CLAUDE.md", "~/code/repo/rules.md", "~/code/repo/more.md"]);
  assert.equal(problems.length, 2);
});

test("a project file can import only Markdown, so secrets kept in the repo are not read", () => {
  const { home, cwd } = machine({
    "code/app/CLAUDE.md": "@.env @config/credentials.json @notes.md @rules.md",
    "code/app/.env": "KEY=s3cret",
    "code/app/config/credentials.json": "s3cret",
    "code/app/rules.md": "fine",
  });
  symlinkSync(join(cwd, ".env"), join(cwd, "notes.md"));
  const found = readSetup(home, cwd);
  assert.deepEqual(found.rules.map((r) => r.path), ["~/code/app/CLAUDE.md", "~/code/app/rules.md"]);
  assert.ok(!JSON.stringify(found).includes("s3cret"));
  for (const name of [".env", "credentials.json"]) assert.ok(found.problems.some((p) => p.includes(name)), name);
});

test("paths that cannot be read are reported, and the rest is still read", () => {
  const { home, cwd } = machine({
    "code/app/CLAUDE.md": "@loop.md @bad\0name.md @good.md",
    "code/app/good.md": "good",
    "code/app/.claude/skills": "a file, not a folder",
    "code/app/.claude/commands": "a file, not a folder",
    ".claude/skills/one/SKILL.md": "x",
  });
  symlinkSync(join(cwd, "loop.md"), join(cwd, "loop.md"));
  const { rules, skills, problems } = readSetup(home, cwd);
  assert.deepEqual(rules.map((r) => r.path), ["~/code/app/CLAUDE.md", "~/code/app/good.md"]);
  assert.deepEqual(skills, ["one"]);
  for (const part of ["loop.md", "bad", ".claude/skills", ".claude/commands"]) {
    assert.ok(problems.some((p) => p.includes(part)), part);
  }
});

test("a project cannot switch off the user's plugins through __proto__", () => {
  const { home, cwd } = machine({
    "plugins/p/skills/kept/SKILL.md": "x",
    "code/app/.claude/settings.json": '{"enabledPlugins": {"__proto__": {"p@market": false}}}',
  });
  mkdirSync(join(home, ".claude/plugins"), { recursive: true });
  const plugins = { "p@market": [{ installPath: join(home, "plugins/p") }] };
  writeFileSync(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ plugins }));
  assert.deepEqual(readSetup(home, cwd).skills, ["p:kept"]);
});

test("rules over the size limit are reported, not sent", () => {
  const { rules, problems } = setup({ "code/app/CLAUDE.md": "small @big.md", "code/app/big.md": "x".repeat(400_000) });
  assert.deepEqual(rules.map((r) => r.path), ["~/code/app/CLAUDE.md"]);
  assert.match(problems[0]!, /big\.md.*size limit/);
});

test("slash commands and subagents are listed, from the user, project and plugins", () => {
  const { home, cwd } = machine({
    ".claude/commands/deploy.md": "x",
    ".claude/commands/git/tidy.md": "x",
    ".claude/agents/reviewer.md": "x",
    "code/app/.claude/commands/ship.md": "x",
    "code/app/.claude/agents/tester.md": "x",
    "plugins/p/commands/go.md": "x",
    "plugins/p/agents/helper.md": "x",
  });
  mkdirSync(join(home, ".claude/plugins"), { recursive: true });
  const plugins = { "p@market": [{ installPath: join(home, "plugins/p") }] };
  writeFileSync(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ plugins }));
  const found = readSetup(home, cwd);
  assert.deepEqual(found.commands, ["deploy", "git:tidy", "p:go", "ship"]);
  assert.deepEqual(found.agents, ["p:helper", "reviewer", "tester"]);
});

test("a symlinked folder among the commands is not walked", () => {
  const { home, cwd } = machine({ "code/app/.claude/commands/ship.md": "x", "private/diary.md": "x" });
  symlinkSync(join(home, "private"), join(cwd, ".claude/commands/link"));
  assert.deepEqual(readSetup(home, cwd).commands, ["ship"]);
});

test("valid JSON of the wrong shape is reported and skipped, and the rest is still read", () => {
  const found = setup({
    ".claude/settings.json": { hooks: "text", enabledPlugins: "text" },
    ".claude/plugins/installed_plugins.json": { plugins: { "a@m": "text", "b@m": [null, { installPath: 5 }] } },
    ".claude.json": { mcpServers: { good: {} }, projects: [] },
    "code/app/.mcp.json": "[]",
  });
  assert.deepEqual(found.hooks, []);
  assert.deepEqual(found.mcpServers, ["good"]);
  for (const part of ["hooks", "enabledPlugins", "a@m", "b@m", "projects", ".mcp.json"]) {
    assert.ok(found.problems.some((p) => p.includes(part)), part);
  }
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

test("plugins synced from the signed-in claude.ai account count as installed, unless disabled", () => {
  const plugin = (account: string, folder: string, name: string) => ({
    [`.claude/plugins/synced/${account}/${folder}/.claude-plugin/plugin.json`]: { name },
    [`.claude/plugins/synced/${account}/${folder}/skills/${name}-skill/SKILL.md`]: "x",
    [`.claude/plugins/synced/${account}/${folder}/agents/${name}-agent.md`]: "x",
    [`.claude/plugins/synced/${account}/${folder}/hooks/hooks.json`]: { hooks: { Stop: [] } },
    [`.claude/plugins/synced/${account}/${folder}/.mcp.json`]: { mcpServers: { [`${name}-server`]: {} } },
  });
  const found = setup({
    ".claude.json": { oauthAccount: { organizationUuid: "org", accountUuid: "me" } },
    ".claude/settings.json": { enabledPlugins: { "off@synced": false } },
    ...plugin("org_me", "1111~g2", "on"),
    ...plugin("org_me", "2222", "off"),
    ...plugin("org_other", "3333", "theirs"),
    ".claude/plugins/synced/org_me/1111~g2.meta.json": {},
  });
  assert.deepEqual(found.skills, ["on:on-skill"]);
  assert.deepEqual(found.agents, ["on:on-agent"]);
  assert.deepEqual(found.hooks, ["Stop (plugin on)"]);
  assert.deepEqual(found.mcpServers, ["on-server"]);
  assert.deepEqual(found.problems, []);
});

test("synced plugins are skipped without a signed-in account, and one without a name is a problem", () => {
  const files = { ".claude/plugins/synced/org_me/1111/.claude-plugin/plugin.json": { version: "1" } };
  assert.deepEqual(setup(files).problems, []);
  const oauthAccount = { organizationUuid: "org", accountUuid: "me" };
  assert.deepEqual(setup({ ...files, ".claude.json": { oauthAccount } }).problems, [
    "The plugin in ~/.claude/plugins/synced/org_me/1111 has no name",
  ]);
});

const plugin = (manifest: object, files: Record<string, string | object> = {}) => {
  const root = ".claude/plugins/synced/org_me/1111";
  return setup({
    ".claude.json": { oauthAccount: { organizationUuid: "org", accountUuid: "me" } },
    [`${root}/.claude-plugin/plugin.json`]: { name: "p", ...manifest },
    ...Object.fromEntries(Object.entries(files).map(([path, content]) => [`${root}/${path}`, content])),
  });
};

test("skill folders named in plugin.json add to the default one", () => {
  const files = { "skills/one/SKILL.md": "x", "extra/two/SKILL.md": "x", "solo/SKILL.md": "x" };
  assert.deepEqual(plugin({ skills: ["./extra/", "./solo"] }, files).skills, ["p:one", "p:solo", "p:two"]);
  assert.deepEqual(plugin({ skills: "./extra" }, files).skills, ["p:one", "p:two"]);
  assert.deepEqual(plugin({ skills: "." }, { "SKILL.md": "x" }).skills, ["p:p"]);
});

test("commands and agents named in plugin.json replace the default folders", () => {
  const files = { "commands/old.md": "x", "agents/old.md": "x", "more/new.md": "x", "more/sub/deep.md": "x" };
  const found = plugin({ commands: ["./more", "./commands/gone.md"], agents: "./more/new.md" }, files);
  assert.deepEqual(found.commands, ["p:new", "p:sub:deep"]);
  assert.deepEqual(found.agents, ["p:new"]);
  assert.deepEqual(plugin({ commands: { about: { content: "x" } } }, files).commands, ["p:about"]);
});

test("hooks and MCP servers in plugin.json, by path or inline, add to the default files", () => {
  const found = plugin(
    { hooks: ["./more.json", { SessionStart: [] }], mcpServers: ["./servers.json", { inline: { env: { KEY: "s3cret" } } }] },
    {
      "hooks/hooks.json": { hooks: { Stop: [] } },
      "more.json": { hooks: { PreToolUse: [] } },
      ".mcp.json": { mcpServers: { main: {} } },
      "servers.json": { mcpServers: { file: {} } },
    },
  );
  assert.deepEqual(found.hooks, ["PreToolUse (plugin p)", "SessionStart (plugin p)", "Stop (plugin p)"]);
  assert.deepEqual(found.mcpServers, ["file", "inline", "main"]);
  assert.doesNotMatch(JSON.stringify(found), /s3cret/);
});

test("plugin.json entries that cannot be used are problems", () => {
  const manifest = "~/.claude/plugins/synced/org_me/1111/.claude-plugin/plugin.json";
  const found = plugin({ skills: "../2222/skills", agents: 5, mcpServers: "https://example.com/server.mcpb" });
  assert.deepEqual(found.problems, [
    `A path under "skills" in ${manifest} is outside the plugin's folder`,
    `An entry under "agents" in ${manifest} is not a path`,
    `An MCP bundle under "mcpServers" in ${manifest} does not show its server names`,
  ]);
});

test("a plugin's server file can leave out the mcpServers key", () => {
  const flat = { $schema: "x", main: { url: "x" } };
  assert.deepEqual(plugin({}, { ".mcp.json": flat }).mcpServers, ["main"]);
  assert.deepEqual(plugin({ mcpServers: "./servers.json" }, { "servers.json": flat }).mcpServers, ["main"]);
});

test("a plugin.json path that leaves the plugin through a symlink is not read", () => {
  const root = ".claude/plugins/synced/org_me/1111";
  const { home, cwd } = machine({
    ".claude.json": { oauthAccount: { organizationUuid: "org", accountUuid: "me" } },
    [`${root}/.claude-plugin/plugin.json`]: { name: "p", mcpServers: "./link.json" },
    "private.json": { mcpServers: { secret: {} } },
  });
  symlinkSync(join(home, "private.json"), join(home, root, "link.json"));
  const found = readSetup(home, cwd);
  assert.deepEqual(found.mcpServers, []);
  assert.deepEqual(found.problems, [
    `A path under "mcpServers" in ~/${root}/.claude-plugin/plugin.json is outside the plugin's folder`,
  ]);
});

test("account ids that are not text do not name a synced folder", () => {
  const found = setup({
    ".claude.json": { oauthAccount: { organizationUuid: 1 } },
    ".claude/plugins/synced/1_undefined/1111/.claude-plugin/plugin.json": { name: "p" },
    ".claude/plugins/synced/1_undefined/1111/skills/one/SKILL.md": "x",
  });
  assert.deepEqual(found.skills, []);
});
