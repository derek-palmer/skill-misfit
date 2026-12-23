import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { askClaude, buildPrompt, verify, type Claim } from "../src/model.ts";
import type { Setup } from "../src/setup.ts";
import type { Skill } from "../src/skill.ts";

const skill: Skill = {
  name: "poster",
  files: [
    { path: "SKILL.md", text: "---\nname: poster\n---\nSign every comment\nwith a robot emoji.\nThen run `/other-skill`.\n" },
    { path: "ref.md", text: "Use the frobnicate command.\n" },
  ],
  notRead: [],
};
const setup: Setup = {
  rules: [{ path: "~/.claude/CLAUDE.md", text: "# Rules\nNever sign comments.\n" }],
  skills: ["other-skill", "pack:packed"],
  commands: ["deploy"],
  agents: ["pack:reviewer"],
  mcpServers: ["files"],
  hooks: ["Stop (plugin x)"],
  problems: [],
};
const claim = (part: Partial<Claim>): Claim => ({
  type: "contradicts-rule",
  message: "Signs comments.",
  skillQuote: "Sign every comment with a robot emoji.",
  ruleQuote: "Never sign comments.",
  needsKind: "",
  needsName: "",
  ...part,
});

test("a contradiction is reported with the file and line of both quotes, even across a line break", () => {
  const { findings, dropped } = verify([claim({})], skill, setup);
  assert.equal(dropped, 0);
  assert.deepEqual(findings, [
    {
      type: "contradicts-rule",
      message: "Signs comments.",
      evidence: [
        { file: "SKILL.md", line: 4, quote: "Sign every comment with a robot emoji." },
        { file: "~/.claude/CLAUDE.md", line: 2, quote: "Never sign comments." },
      ],
    },
  ]);
});

test("a claim with an invented or empty quote is dropped and counted", () => {
  const claims = [
    claim({ skillQuote: "Delete everything." }),
    claim({ ruleQuote: "Never use emoji." }),
    claim({ ruleQuote: "" }),
    claim({ type: "grants-permission", skillQuote: " " }),
  ];
  assert.deepEqual(verify(claims, skill, setup), { findings: [], dropped: 4 });
});

test("a malformed claim is dropped and counted, and the good ones survive", () => {
  const { skillQuote, ...noQuote } = claim({});
  const { needsName, ...noName } = claim({ type: "missing-dependency", needsKind: "skill" });
  const malformed = [null, "text", noQuote, noName, { ...claim({}), type: "something-new" }];
  const { findings, dropped } = verify([...malformed, claim({})], skill, setup);
  assert.equal(findings.length, 1);
  assert.equal(dropped, 5);
});

test("a permission claim needs only the skill's quote", () => {
  const { findings } = verify([claim({ type: "grants-permission", ruleQuote: "" })], skill, setup);
  assert.equal(findings[0]?.evidence.length, 1);
});

test("a dependency is reported only when it is really absent", () => {
  const needs = (needsKind: Claim["needsKind"], needsName: string) =>
    claim({ type: "missing-dependency", skillQuote: "Then run `/other-skill`.", ruleQuote: "", needsKind, needsName });
  const present = [needs("skill", "/other-skill"), needs("skill", "packed"), needs("command", "node"), needs("skill", "poster")];
  present.push(needs("skill", "/deploy"), needs("command", "/deploy"), needs("agent", "reviewer"));
  assert.deepEqual(verify(present, skill, setup), { findings: [], dropped: 0 });
  const absent = [needs("skill", "gone"), needs("command", "no-such-command-here"), needs("tool", "x_tool"), needs("hook", "Stop")];
  absent.push(needs("command", "deploy"), needs("agent", "gone"));
  assert.equal(verify(absent, skill, setup).findings.length, 6);
});

test("the prompt fences untrusted text with a marker the skill cannot predict", () => {
  const marker = (prompt: string) => /<skill-file-([0-9a-f]+) /.exec(prompt)?.[1];
  const [first, second] = [buildPrompt(skill, setup), buildPrompt(skill, setup)];
  assert.ok(marker(first));
  assert.notEqual(marker(first), marker(second));
  for (const text of ["Use the frobnicate command.", "Never sign comments.", "pack:packed", "deploy", "pack:reviewer", "files", "Stop (plugin x)"]) {
    assert.ok(first.includes(text), text);
  }
});

// The stand-in claude is a shell script, which Windows cannot start by name.
const standIn = { skip: process.platform === "win32" && "needs a shell script as the stand-in claude" };

/** Puts a stand-in `claude` first on PATH that records its arguments and prints the given events. */
function fakeClaude(events: object[], exitCode = 0) {
  const dir = mkdtempSync(join(tmpdir(), "misfit-"));
  writeFileSync(join(dir, "out"), events.map((e) => JSON.stringify(e)).join("\n"));
  writeFileSync(
    join(dir, "claude"),
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${dir}/args"\npwd > "${dir}/cwd"\ncat > "${dir}/stdin"\ncat "${dir}/out"\nexit ${exitCode}\n`,
  );
  chmodSync(join(dir, "claude"), 0o755);
  return {
    env: { ...process.env, PATH: dir + delimiter + process.env.PATH },
    read: (name: string) => readFileSync(join(dir, name), "utf8"),
  };
}
const init = { type: "system", subtype: "init", tools: ["StructuredOutput"], mcp_servers: [], model: "claude-test-1" };
const result = { type: "result", subtype: "success", is_error: false, result: "", structured_output: { findings: [claim({})] } };

test("Claude Code runs with tools, MCP and the user's setup off, away from the project, and names its model", standIn, () => {
  const fake = fakeClaude([init, result]);
  assert.deepEqual(askClaude("the prompt", { env: fake.env }), { claims: [claim({})], model: "claude-test-1" });
  const args = fake.read("args").split("\n");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.ok(args.includes("--strict-mcp-config"));
  assert.ok(args.includes("--safe-mode"));
  assert.equal(fake.read("stdin"), "the prompt");
  assert.notEqual(fake.read("cwd").trim(), process.cwd());
});

test("the answer is refused if Claude Code had a tool or MCP server", standIn, () => {
  for (const bad of [{ tools: ["StructuredOutput", "Bash"] }, { mcp_servers: [{ name: "files" }] }, { tools: undefined }]) {
    assert.throws(() => askClaude("p", { env: fakeClaude([{ ...init, ...bad }, result]).env }), /tools/);
  }
});

test("a failed run is an error, never an empty report", standIn, () => {
  const failed = { type: "result", subtype: "success", is_error: true, result: "Not logged in" };
  assert.throws(() => askClaude("p", { env: fakeClaude([init, failed], 1).env }), /Not logged in/);
  assert.throws(() => askClaude("p", { env: fakeClaude([init]).env }), /no result/i);
  assert.throws(() => askClaude("p", { env: fakeClaude([init, { ...result, structured_output: undefined }]).env }), /no result/i);
});

test("a missing claude command says how to run without it", () => {
  assert.throws(() => askClaude("p", { env: { ...process.env, PATH: "/nonexistent" } }), /--static-only/);
});
