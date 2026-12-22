import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { TextFile } from "./skill.ts";

/** What the skill is checked against. MCP servers and hooks are names only: their config can hold secrets. */
export type Setup = {
  rules: TextFile[];
  skills: string[];
  mcpServers: string[];
  hooks: string[];
  problems: string[];
};

type Json = Record<string, any>;

export function readSetup(home: string, cwd: string): Setup {
  const problems: string[] = [];
  const show = (path: string) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

  const readJson = (path: string): Json => {
    if (!existsSync(path)) return {};
    try {
      return JSON.parse(readFileSync(path, "utf8")) ?? {};
    } catch {
      // The parser's own message quotes the file, which can hold secrets.
      problems.push(`${show(path)} is not valid JSON`);
      return {};
    }
  };

  const rules: TextFile[] = [];
  const seen = new Set<string>();
  const addRules = (path: string): void => {
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return;
    const real = realpathSync(path);
    if (seen.has(real)) return;
    seen.add(real);
    const text = readFileSync(path, "utf8");
    rules.push({ path: show(path), text });
    for (const [, target] of text.matchAll(/(?:^|\s)@([^\s`]+)/g)) {
      const clean = target!.replace(/[.,;:)]+$/, "");
      addRules(clean.startsWith("~/") ? join(home, clean.slice(2)) : resolve(dirname(path), clean));
    }
  };
  addRules(join(home, ".claude/CLAUDE.md"));
  for (let dir = cwd; ; dir = dirname(dir)) {
    for (const name of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", "AGENTS.md"]) addRules(join(dir, name));
    if (dir === dirname(dir)) break;
  }

  const skillsIn = (dir: string): string[] =>
    existsSync(dir) ? readdirSync(dir).filter((name) => existsSync(join(dir, name, "SKILL.md"))) : [];
  const skills = [".claude/skills", ".agents/skills"].flatMap((path) => skillsIn(join(home, path)));
  skills.push(...skillsIn(join(cwd, ".claude/skills")));

  const hooks: string[] = [];
  const enabled: Json = {};
  const settingsFiles = [
    join(home, ".claude/settings.json"),
    join(cwd, ".claude/settings.json"),
    join(cwd, ".claude/settings.local.json"),
  ];
  for (const path of new Set(settingsFiles)) {
    const settings = readJson(path);
    Object.assign(enabled, settings.enabledPlugins);
    hooks.push(...Object.keys(settings.hooks ?? {}).map((event) => `${event} (${show(path)})`));
  }

  const userConfig = readJson(join(home, ".claude.json"));
  const mcpServers = [userConfig, userConfig.projects?.[cwd], readJson(join(cwd, ".mcp.json"))].flatMap((config) =>
    Object.keys(config?.mcpServers ?? {}),
  );

  // ponytail: only a plugin's default folders are read. Read plugin.json too if custom paths turn out to matter.
  const plugins: Json = readJson(join(home, ".claude/plugins/installed_plugins.json")).plugins ?? {};
  for (const [id, installs] of Object.entries(plugins)) {
    if (enabled[id] === false) continue;
    const name = id.split("@")[0];
    for (const { installPath } of installs as { installPath: string }[]) {
      skills.push(...skillsIn(join(installPath, "skills")).map((skill) => `${name}:${skill}`));
      const pluginHooks = Object.keys(readJson(join(installPath, "hooks/hooks.json")).hooks ?? {});
      hooks.push(...pluginHooks.map((event) => `${event} (plugin ${name})`));
      mcpServers.push(...Object.keys(readJson(join(installPath, ".mcp.json")).mcpServers ?? {}));
    }
  }

  const unique = (names: string[]) => [...new Set(names)].sort();
  return { rules, skills: unique(skills), mcpServers: unique(mcpServers), hooks: unique(hooks), problems };
}
