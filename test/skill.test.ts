import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkMetadata, readSkill } from "../src/skill.ts";

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "misfit-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const good = "---\nname: tidy\ndescription: Tidies files.\n---\nBody\n";
const metadata = (text: string) => checkMetadata(readSkill(folder({ "SKILL.md": text })));

test("valid frontmatter gives no findings", () => {
  assert.deepEqual(metadata(good), []);
});

test("an unquoted colon in the description is reported with its line", () => {
  const [finding, ...rest] = metadata("---\nname: tidy\ndescription: Tidies files. Note: be quick.\n---\n");
  assert.equal(rest.length, 0);
  assert.equal(finding?.type, "broken-metadata");
  assert.deepEqual(finding?.evidence, [
    { file: "SKILL.md", line: 3, quote: "description: Tidies files. Note: be quick." },
  ]);
});

test("a skill with no frontmatter is reported", () => {
  assert.match(metadata("Just a body\n")[0]!.message, /no frontmatter/i);
});

test("each missing or empty required field is reported", () => {
  const messages = metadata("---\ndescription: ''\n---\n").map((f) => f.message);
  assert.equal(messages.length, 2);
  assert.match(messages[0]!, /name/);
  assert.match(messages[1]!, /description/);
});

test("Windows line endings and a byte order mark are accepted", () => {
  assert.deepEqual(metadata("\uFEFF" + good.replaceAll("\n", "\r\n")), []);
});

test("SKILL.md comes first, then other Markdown; other files are listed as not read", () => {
  const skill = readSkill(folder({ "SKILL.md": good, "a/ref.md": "Ref", "run.sh": "echo" }));
  assert.deepEqual(skill.files.map((f) => f.path), ["SKILL.md", "a/ref.md"]);
  assert.deepEqual(skill.notRead, ["run.sh"]);
});

test("a symlink is never followed, so a skill cannot pull in private files", () => {
  const secret = folder({ "secret.md": "private" });
  const dir = folder({ "SKILL.md": good });
  symlinkSync(join(secret, "secret.md"), join(dir, "notes.md"));
  symlinkSync(secret, join(dir, "more"));
  const skill = readSkill(dir);
  assert.deepEqual(skill.files.map((f) => f.path), ["SKILL.md"]);
  assert.deepEqual(skill.notRead, ["more", "notes.md"]);
});

test("a symlinked SKILL.md is refused", () => {
  const secret = folder({ "secret.md": "private" });
  const dir = folder({});
  symlinkSync(join(secret, "secret.md"), join(dir, "SKILL.md"));
  assert.throws(() => readSkill(dir), /symlink/);
});

test("Markdown over the size limit is listed as not read", () => {
  const skill = readSkill(folder({ "SKILL.md": good, "big.md": "x".repeat(400_000), "small.md": "y" }));
  assert.deepEqual(skill.files.map((f) => f.path), ["SKILL.md", "small.md"]);
  assert.deepEqual(skill.notRead, ["big.md"]);
});

test("a folder without SKILL.md is an error", () => {
  assert.throws(() => readSkill(folder({ "README.md": "hi" })), /SKILL\.md/);
});
