# Quality Check

**Quality Check** is an automatic linting extension for Pi. It runs a linter after every `edit`/`write` tool call and injects the results directly into the model's context — so the agent sees the problems immediately and can fix them in the next step.

## Features

- **Automatic Linting**: After each `edit` or `write`, the file extension is matched against your linter table and the corresponding commands are executed.
- **Layered Configuration**: Three config files are merged key by key, from general to specific — **the most specific wins**:
    - **Global**: `~/.pi/quality-check.json`
    - **Project-Local**: `<cwd>/.pi/quality-check.json`
    - **Environment**: `$PI_QUALITY_CHECK_CONFIG` (highest priority)
- **JSONC Support**: `//` and `/* */` comments are accepted in config files.
- **Sane Defaults**: py→ruff, sh/bash→shellcheck, sql→sqlfluff, lua→luacheck, md→markdownlint-cli2, ts/tsx/js/mjs/cjs→eslint.
- **Requires-Config Guard**: a per-binary list of project config file patterns; the linter only runs if a matching config file is found by walking up the directories from the written file (one warning per binary per session). Shipped default: `eslint` → `["eslint.config.*"]`, which avoids the exit-2 noise of eslint 9+ complaining about a missing flat config.
- **Graceful Degradation**: missing binaries, timeouts, unreadable files — none of it blocks the agent (see below).
- **Visible in the TUI**: a status line is appended to every `edit`/`write` result (green when OK, red when problems), with the full linter output on expand.
- **Built-in Command**: `/quality-check health` and `/quality-check init` for quick setup.

## How it Works

The extension hooks the `tool_result` event of `edit`/`write`:

1. The file's extension is looked up in the `linters` table (e.g. `py`, `ts`, `sql`).
2. Each matching command is run as a child process (no shell), with `{file}` replaced by the absolute path.
3. Outputs are collected, truncated to `maxOutputChars`, and appended to the tool result — visible to the model and persisted in the session.
4. The TUI renderer wraps the native `edit`/`write` result: a collapsed status line (`quality-check: OK` / `quality-check: problems (…)`) with the full output shown in expanded mode (ctrl+o).

### Configuration

```json
{
  "enabled": true,
  "timeoutMs": 10000,
  "maxOutputChars": 4000,
  "linters": {
    "py": [["ruff", "check", "--output-format=concise", "{file}"]],
    "ts": [["eslint", "{file}"]],
    "lua": false
  }
}
```

- `linters` keys are file extensions (without the dot); each value is a list of commands, run in order.
- `{file}` is replaced by the absolute file path.
- `false` or `[]` disables linting for that extension.
- `requiresConfig` (optional): binary → glob patterns (`*`) of project config files. See [Requires-Config Guard](#requires-config-guard) below.
- See `quality-check.example.json` for a copy-ready example (including autofix).

### Autofix

Autofix is configured **per linter, in the config**: just add the fix flag to the command (`--fix` for ruff and eslint). See `quality-check.example.json`.

When a linter modifies the file, the extension detects it via SHA-256 hashing (before/after execution) and discloses it explicitly:

- Status: `quality-check: OK — autofix modified the file (re-read before editing)`
- TUI: the status line turns yellow (warning) instead of green

If autofix misbehaves, remove the flag from the config: you're back to read-only mode, and the agent makes the corrections itself via bash.

Note: shellcheck and luacheck have no autofix; sqlfluff has `sqlfluff fix`.

### Requires-Config Guard

Some linters exit with an error on every file until the project has a config file (eslint 9+ is the classic case: no flat config → exit 2 on every write). The `requiresConfig` guard silences this:

```json
{
  "requiresConfig": {
    "eslint": ["eslint.config.*"],
    "stylelint": ["stylelint.config.*", ".stylelintrc*"]
  }
}
```

For a listed binary, the linter only runs if a matching file is found by walking up the directories from the written file; otherwise it is skipped with a single warning per binary per session. Setting a binary to `false` or `[]` removes the guard (the linter then runs as-is).

### Graceful Degradation

- **Missing binary** (ENOENT) → **one aggregated notification per session** listing all absent linters (`quality-check: 3 linters not found (…)`), then silence.
- **Requires-config guard** with no project config found → skip + one notification per session.
- **Timeout** → a `⏱ timeout` mention; the other linters continue.
- **Deleted file, unreadable config, etc.** → ignored without blocking.

## Installation

### Option 1: As a Pi Package (Recommended)
Since this repository is structured as a Pi package, you can install it directly using the Pi CLI.

**Local installation:**
```bash
pi install ./path/to/quality-check
```

**Global installation (via npm):**
```bash
pi install npm:@yann-perrin/quality-check
```

This method ensures that dependencies are handled correctly and the package is managed via Pi's internal settings.

### Option 2: Single File (Quickest)
If you just want to run the script without managing it as a package, you can copy (or symlink) the `quality-check.ts` file directly into your extensions directory:
- Global: `~/.pi/agent/extensions/quality-check.ts`
- Local: `.pi/extensions/quality-check.ts`

After installation, restart Pi or run `/reload`.

## Usage

### Managing Linters

Use the `/quality-check` command:

- `/quality-check` (no argument): interactive menu (health / init)
- `/quality-check health`: probes every configured linter (`--version`) and lists present (with version) / absent binaries, per file extension
- `/quality-check init`: writes `<cwd>/.pi/quality-check.json` (the project-local layer of the cascade) as **JSONC**: present linters as active lines, absent binaries as commented lines (ready to uncomment after installation); asks for confirmation before overwriting

Autocompletion suggests both subcommands.

### Session Output

When the agent edits a file, you will see a status line in the TUI:

```text
quality-check: OK (ctrl+o to expand results)
```

or, in red, when a linter reports problems:

```text
quality-check: problems (ruff) (ctrl+o to expand results)
```

In expanded mode (ctrl+o), the full linter output is shown in grey.

## License

Copyright (c) 2026 Yann Perrin

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.