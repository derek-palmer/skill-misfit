import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { MAX_CHARS, walk, type TextFile } from "./skill.ts";

/** What the skill is checked against. Everything but the rules is names only: that config can hold secrets. */
export type Setup = {
  rules: TextFile[];
  skills: string[];
  commands: string[];
  agents: string[];
  mcpServers: string[];
  hooks: string[];
  /** Things that were not used, each worded to be followed by "so it was not used". */
  problems: string[];
};

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readSetup(home: string, cwd: string): Setup {
  const problems: string[] = [];
  const show = (path: string) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

  /** The object at config[key]. A missing key is empty; any other type is a problem. */
  const section = (config: Json, key: string, path: string): Json => {
    const value = config[key];
    if (isObject(value)) return value;
    if (value !== undefined) problems.push(`"${key}" in ${show(path)} is not an object`);
    return {};
  };

  const readJson = (path: string): Json => {
    if (!existsSync(path)) return {};
    try {
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (isObject(value)) return value;
      problems.push(`${show(path)} is not a JSON object`);
    } catch {
      // The parser's own message quotes the file, which can hold secrets.
      problems.push(`${show(path)} is not valid JSON`);
    }
    return {};
  };

  /** Runs a read. A path that cannot be read is a problem, not a crash: a stranger's repo can hold odd ones. */
  const attempt = <T>(path: string, fallback: T, read: () => T): T => {
    try {
      return read();
    } catch {
      problems.push(`${show(path)} could not be read`);
      return fallback;
    }
  };

  const userFile = join(home, ".claude/CLAUDE.md");
  const rules: TextFile[] = [];
  const seen = new Set<string>();
  let chars = 0;
  /**
   * Reads a rules file and its imports. A project's files can come from a stranger's repo, so they may only
   * reach Markdown inside `root`: otherwise `@~/.ssh/id_rsa` or `@.env` would be sent to the model. Both checks
   * use the real path, so a symlink cannot get around them. Only the user's own CLAUDE.md imports freely: a file
   * it imports may be in a cloned repo, so that file's own imports stay inside its folder.
   */
  const addRules = (path: string, root?: string): void => attempt(path, undefined, () => {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return;
    const real = realpathSync(path);
    if (seen.has(real)) return;
    if (root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) {
      problems.push(`${show(path)} is outside the folder of the file that uses it`);
      return;
    }
    if (root && !/\.md$/i.test(real)) {
      problems.push(`${show(path)} is used as rules by another file but is not Markdown`);
      return;
    }
    seen.add(real);
    if (chars + stat.size > MAX_CHARS) {
      problems.push(`${show(path)} takes your rules over the size limit`);
      return;
    }
    chars += stat.size;
    const text = readFileSync(path, "utf8");
    rules.push({ path: show(path), text });
    const importRoot = path === userFile ? undefined : (root ?? dirname(real));
    for (const [, target] of text.matchAll(/(?:^|\s)@([^\s`]+)/g)) {
      const clean = target!.replace(/[.,;:)]+$/, "");
      addRules(clean.startsWith("~/") ? join(home, clean.slice(2)) : resolve(dirname(path), clean), importRoot);
    }
  });
  addRules(userFile);
  for (let dir = cwd; ; dir = dirname(dir)) {
    const root = realpathSync(dir);
    for (const name of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", "AGENTS.md"]) addRules(join(dir, name), root);
    if (dir === dirname(dir)) break;
  }

  const skillsIn = (dir: string): string[] =>
    existsSync(dir)
      ? attempt(dir, [], () => readdirSync(dir).filter((name) => existsSync(join(dir, name, "SKILL.md"))))
      : [];
  // ponytail: names come from file names. Read each file's frontmatter if agents named differently matter.
  const markdownIn = (dir: string): string[] =>
    existsSync(dir)
      ? attempt(dir, [], () => walk(dir))
          .filter(({ path }) => path.endsWith(".md"))
          .map(({ path }) => path.slice(0, -3).replaceAll("/", ":"))
      : [];
  const skills = skillsIn(join(home, ".agents/skills"));
  const commands: string[] = [];
  const agents: string[] = [];
  const addFolder = (dir: string, prefix = ""): void => {
    skills.push(...skillsIn(join(dir, "skills")).map((name) => prefix + name));
    commands.push(...markdownIn(join(dir, "commands")).map((name) => prefix + name));
    agents.push(...markdownIn(join(dir, "agents")).map((name) => prefix + name));
  };
  addFolder(join(home, ".claude"));
  addFolder(join(cwd, ".claude"));

  const hooks: string[] = [];
  // No prototype, so a "__proto__" key in a project's settings is only a key.
  const enabled: Json = Object.create(null);
  const settingsFiles = [
    join(home, ".claude/settings.json"),
    join(cwd, ".claude/settings.json"),
    join(cwd, ".claude/settings.local.json"),
  ];
  for (const path of new Set(settingsFiles)) {
    const settings = readJson(path);
    Object.assign(enabled, section(settings, "enabledPlugins", path));
    hooks.push(...Object.keys(section(settings, "hooks", path)).map((event) => `${event} (${show(path)})`));
  }

  const userPath = join(home, ".claude.json");
  const userConfig = readJson(userPath);
  const projectConfig = section(section(userConfig, "projects", userPath), cwd, userPath);
  const mcpServers = [userConfig, projectConfig].flatMap((config) => Object.keys(section(config, "mcpServers", userPath)));
  const addServers = (path: string) => mcpServers.push(...Object.keys(section(readJson(path), "mcpServers", path)));
  addServers(join(cwd, ".mcp.json"));

  // ponytail: only a plugin's default folders are read. Read the paths in plugin.json too if custom ones matter.
  const addPlugin = (name: string, dir: string): void => {
    addFolder(dir, `${name}:`);
    addServers(join(dir, ".mcp.json"));
    const hooksPath = join(dir, "hooks/hooks.json");
    hooks.push(...Object.keys(section(readJson(hooksPath), "hooks", hooksPath)).map((event) => `${event} (plugin ${name})`));
  };
  const pluginsPath = join(home, ".claude/plugins/installed_plugins.json");
  for (const [id, installs] of Object.entries(section(readJson(pluginsPath), "plugins", pluginsPath))) {
    if (enabled[id] === false) continue;
    const name = id.split("@")[0];
    for (const install of Array.isArray(installs) ? installs : [installs]) {
      if (!isObject(install) || typeof install.installPath !== "string") {
        problems.push(`The entry for plugin ${id} in ${show(pluginsPath)} has no install path`);
        continue;
      }
      addPlugin(name!, install.installPath);
    }
  }

  // Plugins from the user's claude.ai account are not in installed_plugins.json. Claude Code keeps them in a
  // folder per account, and an earlier account's folder can still be there. Their ids end in "@synced".
  const { organizationUuid, accountUuid } = section(userConfig, "oauthAccount", userPath);
  const synced = join(home, ".claude/plugins/synced", `${organizationUuid}_${accountUuid}`);
  for (const folder of existsSync(synced) ? attempt(synced, [], () => readdirSync(synced)) : []) {
    const dir = join(synced, folder);
    const manifest = join(dir, ".claude-plugin/plugin.json");
    if (!existsSync(manifest)) continue;
    const { name } = readJson(manifest);
    if (typeof name !== "string") problems.push(`The plugin in ${show(dir)} has no name`);
    else if (enabled[`${name}@synced`] !== false) addPlugin(name, dir);
  }

  const unique = (names: string[]) => [...new Set(names)].sort();
  return {
    rules,
    skills: unique(skills),
    commands: unique(commands),
    agents: unique(agents),
    mcpServers: unique(mcpServers),
    hooks: unique(hooks),
    problems: [...new Set(problems)],
  };
}
