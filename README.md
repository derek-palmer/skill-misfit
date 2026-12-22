# skill-misfit

Before you install an agent skill, see where it does not fit your setup.

**Status: design stage. There is no code yet, and nothing is published on npm.**

A skill is a set of instructions written by someone else. It can be free of malware and still be wrong
for you. `skill-misfit` will read a skill as text and report where it:

- contradicts the rules in your own `CLAUDE.md` or `AGENTS.md`
- gives itself permission to do things you did not ask for
- needs tools, hooks or other skills that you do not have
- has broken metadata, so it does not load

Each finding will quote the lines it is based on, so you can judge it yourself.

## Planned first version

- A TypeScript command-line tool, run with `npx`.
- Checks one local skill folder at a time.
- Supports Claude Code first: `CLAUDE.md`, `AGENTS.md`, `~/.claude/skills`, `~/.agents/skills` and
  installed plugins.
- Uses static checks where they are enough, plus one model pass through the Claude Code you already
  have, with its tools turned off. No new API key.
- Reports only. It never runs anything from the skill, and never edits your files.

## Not covered

- Duplicate skill names and shared trigger phrases: see
  [skill-doctor](https://github.com/xigua-wang/skill-doctor).
- Security scanning: see [SkillVet](https://github.com/md1qamar/skillvet).

## License

[MIT](LICENSE)
