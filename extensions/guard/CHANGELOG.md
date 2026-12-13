# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-13

### Added

- Non-interactive mode support (print mode `pi -p` and JSON mode): tool calls not covered by rules are now handled by a default action instead of an approval prompt that cannot be displayed. The default action is controlled by the `GUARD_DEFAULT_ACTION` environment variable (`block` by default, or `allow`).

## [0.2.1] - 2026-12-07

### Changed

- The approval prompt now shows the action value in its label (e.g. `Security: bash → rm -rf /important/dir`), making it easier to see at a glance what the agent wants to do.

## [0.2.0] - 2026-12-04

### Added

- The location and name of the project-local rules file can now be set via the `GUARD_RULES` environment variable (relative paths are resolved against the project directory; defaults to `.pi/guard_rules.json`). This makes it possible to run two Pi instances in the same project with different rules (e.g. a coder instance that cannot touch tests, and a tester instance that cannot touch source code).

### Changed

- Rule precedence is now based on specificity: a rule with fewer `*` wildcards takes precedence over a more general one. At equal specificity, local rules take precedence over global rules, and blacklist rules take precedence over whitelist rules.

## [0.1.x]

This changelog started at 0.2.0; changes in earlier versions were not tracked.

[0.2.0]: https://github.com/Le-Yann/pi-tools/releases/tag/v0.2.0
[0.2.1]: https://github.com/Le-Yann/pi-tools/releases/tag/v0.2.1
[0.3.0]: https://github.com/Le-Yann/pi-tools/releases/tag/v0.3.0