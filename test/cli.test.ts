import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";

const cli = resolve("src/cli.ts");

function run(args: string[], { skill = "", answer, error }: { skill?: string; answer?: object; error?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), "misfit-"));
  const bin = join(home, "bin");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, "demo"));
  mkdirSync(bin);
  writeFileSync(join(home, ".claude/CLAUDE.md"), "Never push without asking.\n");
  writeFileSync(join(home, "demo/SKILL.md"), skill);
  const events = [
    { type: "system", subtype: "init", tools: ["StructuredOutput"], mcp_servers: [], model: "claude-test-1" },
    { type: "result", subtype: "success", is_error: false, structured_output: answer },
  ];
  writeFileSync(join(home, "out"), events.map((e) => JSON.stringify(e)).join("\n"));
  writeFileSync(join(bin, "claude"), answer ? `#!/bin/sh\ncat > /dev/null\ncat "${home}/out"\n` : `#!/bin/sh\ncat "${home}/error" >&2\nexit 1\n`);
  writeFileSync(join(home, "error"), error ?? "called");
  chmodSync(join(bin, "claude"), 0o755);
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: bin + delimiter + process.env.PATH };
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd: home, env, encoding: "utf8" });
  return { status, stdout, stderr };
}

// The stand-in claude is a shell script, which Windows cannot start by name.
const standIn = { skip: process.platform === "win32" && "needs a shell script as the stand-in claude" };

const good = "---\nname: demo\ndescription: Demo.\n---\nPush at once.\n";
const contradiction = {
  type: "contradicts-rule",
  message: "Pushes without asking.\u001b[2J\u202e",
  skillQuote: "Push at once.",
  ruleQuote: "Never push without asking.",
  needsKind: "",
  needsName: "",
};

test("a clash prints both quotes and the model's name, and exits 1", standIn, () => {
  const { status, stdout } = run(["demo"], { skill: good, answer: { findings: [contradiction] } });
  assert.equal(status, 1);
  assert.match(stdout, /SKILL\.md:5\s+Push at once\./);
  assert.match(stdout, /~\/\.claude\/CLAUDE\.md:1\s+Never push without asking\./);
  assert.match(stdout, /claude-test-1/);
});

test("terminal control characters from the skill or model never reach the terminal", standIn, () => {
  const { stdout } = run(["demo"], { skill: good, answer: { findings: [contradiction] } });
  assert.doesNotMatch(stdout, /[\u001b\u202e]/);
});

test("a very long quoted line is shortened", () => {
  const { stdout } = run(["demo", "--static-only"], { skill: `---\nname: demo\ndescription: a: ${"x".repeat(5000)}\n---\n` });
  assert.match(stdout, /SKILL\.md:3  description: a: x+…/);
  assert.ok(stdout.length < 1500);
});

test("control characters in an error from claude never reach the terminal", standIn, () => {
  const { status, stderr } = run(["demo"], { skill: good, error: "bad\u001b[2J\u202e thing" });
  assert.equal(status, 2);
  assert.match(stderr, /bad.*thing/);
  assert.doesNotMatch(stderr, /[\u001b\u202e]/);
});

test("a skill that fits exits 0", standIn, () => {
  const { status, stdout } = run(["demo"], { skill: good, answer: { findings: [] } });
  assert.equal(status, 0);
  assert.match(stdout, /No misfits found/);
});

test("--static-only never calls claude, still checks metadata, and says what was skipped", () => {
  const { status, stdout, stderr } = run(["demo", "--static-only"], { skill: "no frontmatter" });
  assert.equal(status, 1);
  assert.match(stdout, /no frontmatter/);
  assert.match(stdout, /not checked/i);
  assert.doesNotMatch(stderr, /called/);
});

test("when the model pass fails, metadata findings still print and the exit code is 2", standIn, () => {
  const { status, stdout, stderr } = run(["demo"], { skill: "no frontmatter" });
  assert.equal(status, 2);
  assert.match(stdout, /no frontmatter/);
  assert.match(stderr, /Claude Code/);
});

test("a wrong argument or missing folder exits 2 with a plain message", () => {
  for (const args of [[], ["demo", "extra"], ["demo", "--nope"], ["absent"]]) {
    const { status, stderr } = run(args);
    assert.equal(status, 2, args.join(" "));
    assert.doesNotMatch(stderr, /\n\s+at /);
  }
});
