import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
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
  const show = (path: string) => (path.startsWith(home + sep) ? `~${path.slice(home.length).replaceAll(sep, "/")}` : path);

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
  const addFolder = (dir: string): void => {
    skills.push(...skillsIn(join(dir, "skills")));
    commands.push(...markdownIn(join(dir, "commands")));
    agents.push(...markdownIn(join(dir, "agents")));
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

  /**
   * Adds what a plugin brings. Its plugin.json can name more places: `skills`, `hooks` and `mcpServers` add to
   * the default ones, `commands` and `agents` replace them. Claude Code does not load a path outside the plugin.
   */
  // ponytail: a marketplace entry can add places too. Read marketplace.json if that turns out to matter.
  const addPlugin = (name: string, dir: string): void => {
    const root = resolve(dir);
    const manifestPath = join(root, ".claude-plugin/plugin.json");
    const manifest = readJson(manifestPath);
    /** The entries under a key: full paths, and objects as they are. */
    const entries = (key: string): (string | Json)[] =>
      [manifest[key] ?? []].flat().flatMap((entry: unknown): (string | Json)[] => {
        const where = `under "${key}" in ${show(manifestPath)}`;
        if (isObject(entry)) return [entry];
        if (typeof entry !== "string") problems.push(`An entry ${where} is not a path`);
        else if (/\.(mcpb|dxt)$/i.test(entry)) problems.push(`An MCP bundle ${where} does not show its server names`);
        else {
          const path = resolve(root, entry);
          const inside = (base: string, target: string) => target === base || target.startsWith(base + sep);
          // The real path too, so a symlink cannot lead out.
          const real = existsSync(path) ? attempt(path, "", () => realpathSync(path)) : undefined;
          if (inside(root, path) && (real === undefined || inside(realpathSync(root), real))) return [path];
          problems.push(`A path ${where} is outside the plugin's folder`);
        }
        return [];
      });
    const paths = (key: string) => entries(key).filter((entry) => typeof entry === "string");
    const fileName = (path: string) => (path.endsWith(".md") && existsSync(path) ? [basename(path, ".md")] : []);
    /** The keys of an object kept in a default file, in files the manifest names, or in the manifest itself. */
    const keys = (key: string, file: string) =>
      [join(root, file), ...entries(key)].flatMap((entry) => {
        if (typeof entry !== "string") return Object.keys(entry);
        const config = readJson(entry);
        // A plugin's server file can be the map itself, without the "mcpServers" key around it.
        if (key === "mcpServers" && !(key in config)) return Object.keys(config).filter((name) => isObject(config[name]));
        return Object.keys(section(config, key, entry));
      });

    const found = {
      skills: [
        ...skillsIn(join(root, "skills")),
        ...paths("skills").flatMap((path) =>
          existsSync(join(path, "SKILL.md")) ? [path === root ? name : basename(path)] : skillsIn(path),
        ),
      ],
      commands: manifest.commands === undefined
        ? markdownIn(join(root, "commands"))
        : entries("commands").flatMap((entry) => {
            if (typeof entry !== "string") return Object.keys(entry);
            return entry.endsWith(".md") ? fileName(entry) : markdownIn(entry);
          }),
      agents: manifest.agents === undefined ? markdownIn(join(root, "agents")) : paths("agents").flatMap(fileName),
    };
    skills.push(...found.skills.map((skill) => `${name}:${skill}`));
    commands.push(...found.commands.map((command) => `${name}:${command}`));
    agents.push(...found.agents.map((agent) => `${name}:${agent}`));
    hooks.push(...keys("hooks", "hooks/hooks.json").map((event) => `${event} (plugin ${name})`));
    mcpServers.push(...keys("mcpServers", ".mcp.json"));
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
  const signedIn = typeof organizationUuid === "string" && typeof accountUuid === "string";
  for (const folder of signedIn && existsSync(synced) ? attempt(synced, [], () => readdirSync(synced)) : []) {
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
