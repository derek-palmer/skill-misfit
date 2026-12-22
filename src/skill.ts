import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseDocument } from "yaml";

export type Evidence = { file: string; line: number; quote: string };

export type Finding = {
  type: "contradicts-rule" | "grants-permission" | "missing-dependency" | "broken-metadata";
  message: string;
  evidence: Evidence[];
};

export type TextFile = { path: string; text: string };

export type Skill = { name: string; files: TextFile[]; notRead: string[] };

// The limit for the skill, and again for the user's rules. About 100,000 tokens each, so both fit in one request.
export const MAX_CHARS = 400_000;

/** Lists everything under dir. readdir's own recursive mode follows symlinked folders, so it is not used. */
export function walk(dir: string, prefix = ""): { path: string; readable: boolean }[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = prefix + entry.name;
    return entry.isDirectory() ? walk(dir, `${path}/`) : [{ path, readable: entry.isFile() }];
  });
}

/** Reads a skill's Markdown as text. Nothing in the folder is run, and symlinks are not followed. */
export function readSkill(dir: string): Skill {
  const main = lstatSync(join(dir, "SKILL.md"), { throwIfNoEntry: false });
  if (!main) throw new Error(`No SKILL.md in ${dir}`);
  if (!main.isFile()) throw new Error(`SKILL.md in ${dir} is a symlink or not a regular file, so it was not read`);

  const paths = walk(dir).sort(
    (a, b) => Number(b.path === "SKILL.md") - Number(a.path === "SKILL.md") || (a.path < b.path ? -1 : 1),
  );

  const files: TextFile[] = [];
  const notRead: string[] = [];
  let chars = 0;
  for (const { path, readable } of paths) {
    const text = readable && /\.md$/i.test(path) ? readFileSync(join(dir, path), "utf8").replace(/^\uFEFF/, "") : null;
    if (text === null || chars + text.length > MAX_CHARS) {
      if (path === "SKILL.md") throw new Error(`SKILL.md in ${dir} is over ${MAX_CHARS} characters`);
      notRead.push(path);
      continue;
    }
    chars += text.length;
    files.push({ path, text });
  }
  return { name: basename(resolve(dir)), files, notRead };
}

export function checkMetadata(skill: Skill): Finding[] {
  const text = skill.files[0]!.text;
  const lines = text.split(/\r?\n/);
  const broken = (message: string, line = 1): Finding => ({
    type: "broken-metadata",
    message,
    evidence: [{ file: "SKILL.md", line, quote: lines[line - 1] ?? "" }],
  });

  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---");
  if (lines[0]?.trimEnd() !== "---" || end === -1) {
    return [broken("SKILL.md has no frontmatter block, so it has no name or description.")];
  }

  const doc = parseDocument(lines.slice(1, end).join("\n"));
  const error = doc.errors[0];
  if (error) {
    const reason = error.message.split(" at line ")[0];
    // The YAML starts on line 2 of the file.
    return [broken(`The frontmatter is not valid YAML, so some tools refuse the skill: ${reason}.`, (error.linePos?.[0].line ?? 1) + 1)];
  }

  const missing = ["name", "description"].filter((key) => {
    const value = doc.get(key);
    return typeof value !== "string" || value.trim() === "";
  });
  return missing.map((key) => broken(`The frontmatter has no ${key}.`));
}
