#!/usr/bin/env node
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { askClaude, buildPrompt, verify } from "./model.ts";
import { readSetup } from "./setup.ts";
import { checkMetadata, readSkill, type Finding } from "./skill.ts";

const USAGE = `Usage: skill-misfit <skill-folder> [--static-only] [--model <name>]

Shows where an agent skill does not fit your Claude Code setup. Run it from the project where you
would use the skill. It never runs the skill and never changes your files.

  --static-only   Check only the metadata. Does not call Claude Code.
  --model <name>  The Claude Code model to use.

The skill's Markdown, your CLAUDE.md and AGENTS.md files, and the names of your skills, commands,
subagents, hooks and MCP servers go to the model through your own Claude Code login.

Exit code: 0 nothing found, 1 something found, 2 the check did not finish.`;

const TITLES: Record<Finding["type"], string> = {
  "contradicts-rule": "Contradicts your rules",
  "grants-permission": "Gives itself permission",
  "missing-dependency": "Needs something you don't have",
  "broken-metadata": "Broken metadata",
};

// Skill and model text is untrusted: control and text-direction characters could rewrite the terminal.
const clean = (line: string) => line.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ");
const print = (line: string) => console.log(clean(line));

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "static-only": { type: "boolean" }, model: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length !== 1) throw new Error(USAGE);

  const skill = readSkill(positionals[0]!);
  const setup = readSetup(homedir(), process.cwd());
  const findings = checkMetadata(skill);
  const notes = setup.problems.map((problem) => `${problem}, so it was not used.`);
  if (skill.notRead.length > 0) {
    notes.push(`Files in the skill that were not read: ${skill.notRead.length}. Only Markdown is read, up to a size limit.`);
  }

  let failure: string | undefined;
  if (values["static-only"]) {
    notes.push("Rules, permissions and dependencies were not checked (--static-only).");
  } else {
    console.error("Asking Claude Code. This can take a minute.");
    try {
      const answer = askClaude(buildPrompt(skill, setup), { model: values.model });
      const { findings: verified, dropped } = verify(answer.claims, skill, setup);
      findings.push(...verified);
      notes.push(`Rules, permissions and dependencies were judged by ${answer.model}. Another run can differ.`);
      if (dropped > 0) notes.push(`Model findings left out because they were malformed or quoted text that is not in the files: ${dropped}.`);
    } catch (error) {
      failure = (error as Error).message;
      notes.push("Rules, permissions and dependencies were not checked, because the model pass failed.");
    }
  }

  print(`${skill.name}: ${findings.length === 0 ? "No misfits found" : `${findings.length} found`}`);
  print(`Rules read: ${setup.rules.map((file) => file.path).join(", ") || "none"}`);
  for (const { type, message, evidence } of findings) {
    print("");
    print(`${TITLES[type]}: ${message}`);
    for (const { file, line, quote } of evidence) {
      print(`  ${file}:${line}  ${quote.length > 300 ? `${quote.slice(0, 300)}…` : quote}`);
    }
  }
  print("");
  for (const note of notes) print(`Note: ${note}`);
  if (failure) throw new Error(failure);
  return findings.length === 0 ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  for (const line of (error as Error).message.split("\n")) console.error(clean(line));
  process.exitCode = 2;
}
