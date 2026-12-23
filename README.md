<a id="top"></a>

# ![Skill-Misfit](docs/assets/Skill-Misfit-Banner.svg)

Before you install an agent skill, see where it does not fit your setup.

**Status: first version, not on npm yet.**

A skill is a set of instructions written by someone else. It can be free of malware and still be wrong
for you. `skill-misfit` reads a skill as text and reports where it:

- contradicts the rules in your own `CLAUDE.md` or `AGENTS.md`
- gives itself permission to do things you did not ask for
- needs tools, hooks, commands, subagents or other skills that you do not have
- has broken metadata, so some tools refuse to load it

Each finding quotes the lines it is based on, so you can judge it yourself:

```
poster: 1 found
Rules read: ~/.claude/CLAUDE.md

Contradicts your rules: The skill signs every comment, and your rules forbid signatures.
  SKILL.md:12  Sign every comment with a robot emoji.
  ~/.claude/CLAUDE.md:8  Never sign comments.
```

## Use

You need Node 22.18 or later, and [Claude Code](https://code.claude.com) installed and logged in.

```bash
git clone https://github.com/derek-palmer/skill-misfit
cd skill-misfit && npm install && npm run build && npm link
```

Then, from the project where you would use the skill:

```bash
skill-misfit path/to/skill-folder
```

- `--static-only` checks only the metadata and does not call Claude Code.
- `--model <name>` picks the Claude Code model.

Exit code: 0 nothing found, 1 something found, 2 the check did not finish.

## How it works

1. It reads the skill's Markdown, your `CLAUDE.md` and `AGENTS.md` files with their `@` imports, and the
   names of your skills, slash commands, subagents, hooks and MCP servers, including those from plugins
   and from plugins synced from your claude.ai account.
   Your own `~/.claude/CLAUDE.md` can import any file. Every other file can import only Markdown
   from its own folder, so a cloned repo cannot send your keys or `.env` files to the model.
   The report says what was left out.
2. It checks the metadata itself.
3. It asks your own Claude Code to find the rest, with tools, MCP servers and customizations off.
   This uses your normal Claude Code plan or API account. If Claude Code reports that any tool was on,
   the answer is not used.
4. It drops any finding whose quotes are not really in the files, and any "missing" skill, command
   or subagent that you do have.

It never runs anything from the skill, never follows symlinks in it, and never edits your files.

## Limits

- The model's judgement can be wrong and can differ between runs. No findings does not prove that a
  skill fits, and a hostile skill may try to talk the model out of reporting it.
- Only Markdown is read. Scripts in the skill are counted, not checked.
- MCP servers are known by name only, and claude.ai connectors are not visible. A tool from one of those
  can be reported as missing.
- Claude Code only. Real use has been on Linux only. The tests also run on macOS and Windows, but the ones for
  the Claude Code call do not run on Windows.
- On Windows, the `claude` command must be a `claude.exe`. A `claude.cmd` from an npm install is not found.

## Not covered

- Duplicate skill names and shared trigger phrases: see
  [skill-doctor](https://github.com/xigua-wang/skill-doctor).
- Security scanning: see [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector).

## License

[MIT](LICENSE)

<p align="center"><a href="#top"><img src="docs/assets/Skill-Misfit-Icon.svg" width="56" alt="Back to top"></a></p>
