# Guard

**Guard** is a security extension for Pi that provides fine-grained control over the actions the agent can perform. It allows you to define security rules to whitelist or blacklist specific tool calls, such as `bash` commands or file operations (`edit`, `write`).

## Features

- **Tool Interception**: Automatically monitors `bash`, `edit`, and `write` tool calls.
- **Dual-Layer Security**:
    - **Global Rules**: Apply to all projects (stored in `~/.pi/guard_rules.json`).
    - **Project-Local Rules**: Apply only to the current project (stored in `.pi/guard_rules.json` by default, or at a custom location set via the `GUARD_RULES` environment variable).
- **Interactive Approval**: When an unlisted action is requested, Pi will prompt you to:
    - Allow once.
    - Block once (with an optional reason).
    - Whitelist locally.
    - Blacklist locally (with an optional reason).
- **Wildcard Support**: Use `*` in your rules to match patterns (e.g., `bash:rm -rf *`).
- **Non-Interactive Mode**: In print mode (`pi -p`) and JSON mode, no prompt can be shown; tool calls not covered by rules are handled by a default action controlled via the `GUARD_DEFAULT_ACTION` environment variable (`block` by default, or `allow`).
- **Rule Management**: Use the built-in `/guard` command to edit, delete, or move rules between local and global scopes.

## How it Works

Guard creates a "rule key" for every intercepted tool call using the format:
`toolName:sanitizedActionValue`

- For **`bash`**: The `actionValue` is the command string (sanitized to remove newlines).
- For **`edit`** and **`write`**: The `actionValue` is the file path.
- For other tools: The `actionValue` is a JSON representation of the input.

### Security Policy Logic

Guard resolves rules by comparing how **specific** each matching rule is, and how **safe** it is:

1.  **Precedence of Specificity**: The most specific rule wins. A rule with fewer `*` wildcards is more specific, so a precise rule (e.g. `bash:git push`) takes precedence over a general one (e.g. `bash:*`).
2.  **Precedence of Scope**: At equal specificity, **Local rules take precedence over Global rules.**
3.  **Precedence of Action**: At equal scope, **Blacklist rules take precedence over Whitelist rules.** A blocked action stays blocked unless a more specific rule explicitly allows it.

In summary, the decision process is:
`Check Local Blacklist` -> `Check Local Whitelist` -> `Check Global Blacklist` -> `Check Global Whitelist` -> `Prompt for Approval` (interactive) or `GUARD_DEFAULT_ACTION` (non-interactive).

### Example Rules

| Tool   | Action             | Rule Key (for `guard_rules.json`) | Description                         |
|:-------|:-------------------|:----------------------------------|:------------------------------------|
| `bash` | `ls -la`           | `bash:ls -la`                     | Exact match for `ls -la`            |
| `bash` | `rm -rf /tmp/test` | `bash:rm -rf /tmp/test*`          | Matches any `rm` in `/tmp/test`     |
| `write`| `/etc/hosts`       | `write:/etc/hosts`                | Protects a specific file            |
| `edit` | `src/main.ts`      | `edit:src/main.ts`                | Whitelists editing a specific file  |

### Custom Rules Location

Set the `GUARD_RULES` environment variable to change where project-local rules are stored. Relative paths are resolved against the project directory:

```bash
GUARD_RULES=my-rules.json pi          # relative path, resolved against the project directory
GUARD_RULES=~/.pi/work_rules.json pi  # absolute path
```

This also makes it easy to run two Pi instances in the same project with different rules — for example, one instance that writes code but cannot touch the tests, and another that runs tests but cannot touch the source code:

```bash
GUARD_RULES=.pi/coder_rules.json pi   # instance 1: no write access to tests
GUARD_RULES=.pi/tester_rules.json pi  # instance 2: no write access to source code
```

### Non-Interactive Default Action

In non-interactive modes (print mode `pi -p`, JSON mode), Guard cannot display an approval prompt. Tool calls not covered by rules are then handled by the `GUARD_DEFAULT_ACTION` environment variable:

- `block` (default): the call is blocked, as if it were blacklisted.
- `allow`: the call is allowed.

```bash
pi -p "..."                            # uncovered calls are blocked (default)
GUARD_DEFAULT_ACTION=allow pi -p "..."   # uncovered calls are allowed
```

Rules always take precedence: whitelisted calls are allowed and blacklisted calls are blocked, regardless of this variable. The variable has no effect in interactive mode, where the approval prompt is always shown for uncovered calls.

## Installation

### Option 1: As a Pi Package (Recommended)
Since this repository is structured as a Pi package, you can install it directly using the Pi CLI.

**Local installation:**
```bash
pi install ./path/to/guard
```

**Global installation (via npm):**
```bash
pi install npm:@yann-perrin/guard
```

This method ensures that dependencies are handled correctly and the package is managed via Pi's internal settings.

### Option 2: Single File (Quickest)
If you just want to run the script without managing it as a package, you can copy the `guard.ts` file directly into your extensions directory:
- Global: `~/.pi/agent/extensions/guard.ts`
- Local: `.pi/extensions/guard.ts`

After installation, restart Pi or run `/reload`.

## Usage

### During a Session

When the agent attempts a protected action that isn't in your whitelist/blacklist, you will see a prompt:

```text
Security: bash → rm -rf /important/dir
The agent wants to: rm -rf /important/dir
?
> Allow Once
> Block Once
> Whitelist (Local)
> Blacklist (Local)
```

### Managing Rules

Use the `/guard` command to manage your security policy:

```bash
/guard
```

This will open an interactive menu allowing you to:
- **Select a list**: Choose between Local/Global Whitelists/Blacklists.
- **Edit a rule**: Change the pattern (supporting `*` wildcards).
- **Delete a rule**: Remove a rule from the list.
- **Toggle Local/Global**: Move a rule from your project-local config to your global config, or vice versa.

## License

Copyright (c) 2026 Yann Perrin

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
