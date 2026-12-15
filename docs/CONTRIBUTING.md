# Contributing

Thank you for helping improve Rinco Pi HUD. This guide describes the local development, testing, and submission workflow.

## Development environment

Before you begin, install:

- Node.js 22.19 or later
- npm
- Pi, for validating the HUD footer in a real TUI

Clone the project and install its dependencies:

```bash
git clone https://github.com/Rinisnotarobot/rinco-pi-hud.git
cd rinco-pi-hud
npm install
```

Pi loads the TypeScript extension directly, so this project has no separate build step. Accordingly, `tsconfig.json` sets `noEmit: true` — it is used only for type checking (`npm run typecheck`), never for compiling output.

## Available commands

| Command | Description |
| --- | --- |
| `npm test` | Run the complete Vitest suite once. |
| `npm run test:watch` | Run Vitest in watch mode and retest when files change. |
| `npm run typecheck` | Run TypeScript type checking with `tsc --noEmit`. |
| `npm run lint` | Run ESLint over `extensions/` and `tests/`. |
| `npm run lint:fix` | Run ESLint and apply its automatic fixes. |
| `npm run format:check` | Check Prettier formatting for the TypeScript sources and the two config files. |
| `npm run format` | Apply Prettier formatting to the same files. |
| `npm run verify` | Run `format:check`, `typecheck`, `lint`, and `test`, in that order. |
| `npm run pack:check` | Inspect the publishable package with `npm pack --dry-run` without publishing it. |

This table mirrors `package.json#scripts`. Nothing in this repository generates it, so update it by hand
when a script is added, renamed, or removed.

## Testing

Before submitting a change, run:

```bash
npm run verify
npm run pack:check
```

`npm run verify` checks Prettier formatting, TypeScript types, ESLint rules, and the Vitest suite.

Tests live in `tests/`:

- `zentui-status.test.ts` — Config counts, telemetry, and skill activity.
- `mcp-status.test.ts` — Pi runtime MCP namespaces, exposure filtering, and dynamic tool changes.
- `mcp-footer.test.ts` — MCP count rendering, segment controls, custom formats, and legacy third-party statuses.
- `codex-usage.test.ts` — Codex payload normalization and model-specific quota formatting.
- `footer-layout.test.ts` — Four-group categorized layout, segment wrapping, and narrow-width budget.
- `footer-groups.test.ts` — Semantic Project, Session, Activity, and Usage segment ordering.
- `footer-segment-controls.test.ts` — Independent status controls and legacy-config migration.
- `footer-row-controls.test.ts` — Per-row command parsing, persistence, and configuration defaults.
- `model-switch-statusline.test.ts` — Model switch statusline integration.
- `model-usage-refresh.test.ts` — Model usage refresh integration.
- `token-switch-usage.test.ts` — Token Switch balance formatting.
- `deepseek-balance.test.ts` — DeepSeek balance parsing, formatting, and query safety.
- `github-copilot-credits.test.ts` — GitHub Copilot AI-credits parsing, formatting, query safety, and statusline integration.
- `footer-template-enhancements.test.ts` — Conditional joining, compact packing and alignment.
- `footer-options.test.ts` — New layout persistence, direct commands and settings routes.
- `footer-lifecycle.test.ts` — Root wiring, ownership/demand cleanup, clock teardown and inactive network gating.
- `repository-path.test.ts` — Repository paths, worktrees, safe fallback and stale roots.
- `live-metadata.test.ts` — Demand gating, GitHub identity/TTL and completed-call token rate.
- `zentui-footer-integration.test.ts` — Publisher bounds, atomic values, links, hidden mode and optional telemetry.

Upstream source versions and adaptation boundaries are recorded in [upstream-zentui.md](upstream-zentui.md).

When adding tests:

1. Use Vitest's `describe`, `it`, and `expect` APIs.
2. Name files `*.test.ts` and place them in `tests/`.
3. Prefer user-observable behavior over internal implementation details.
4. Use Vitest fake timers for timer-dependent behavior and restore them after each test.
5. Keep tests isolated from one another and independent of a real terminal.

In addition to automated tests, validate HUD behavior in a real Pi TUI across different terminal widths, model switches, and project types.

## Code style

The project uses ESLint for code-quality checks and Prettier for deterministic formatting:

```bash
npm run lint
npm run lint:fix
npm run format:check
npm run format
```

Follow the configured conventions:

- Use TypeScript ESM and explicit types.
- Use tab indentation, double quotes, and semicolons.
- Keep extension lifecycle handling clear and release timers and UI state during `session_shutdown`.
- Do not add ignore rules, skip tests, or weaken types merely to bypass a check.

## Architecture notes

The HUD extension is organized into functional modules under `extensions/hud/`:

- **`index.ts`** — Composition root for controllers, shared state, and UI installation.
- **`commands/`** — `/hud` presentation and its configuration-persistence controller.
- **`config/`** — Configuration model, normalization, and persistence.
- **`footer/`** — Footer rendering, semantic group construction, responsive layout, and templates.
- **`segments/`** — State collectors: Git, runtime, MCP, skills, projects, etc.
- **`session/`** — Pi event registration, lifecycle generations, and live-context throttling.
- **`state/`** — Shared footer state, telemetry reducer, and project-refresh controller.
- **`telemetry/`** — Usage formatting, provider balance/credit probes, and Codex subscription client.
- **`ui/`** — Icons and terminal style utilities.

`assets/readme/` holds the README visuals. Both boards are generated, not drawn: `source/capture-footer.mts`
runs the real `installFooter` render path over a checkout plus a real Pi session transcript, and
`source/build-assets.mts` converts the ANSI rows into SVG. Regenerate them with `npx tsx` as described in
the README instead of editing the `.svg` files by hand.

Key conventions:

- Keep composition in `index.ts`, Pi event listeners in `session/event-handlers.ts`, and avoid file reads or subprocesses in `render()`.
- Async results check session generation before applying.
- Timers should be cleaned up on shutdown and `unref()` where possible.
- State collectors return explicit `ok` / `error` / `not found` semantics.
- Use `visibleWidth()` and `truncateToWidth()` for terminal width calculations.

## Releases

npm releases use GitHub Trusted Publishing through `.github/workflows/publish.yml`; no `NPM_TOKEN` repository secret is required. The workflow has narrowly scoped `id-token: write` permission, verifies the package, and publishes with provenance.

1. Update the same version in `package.json` and `package-lock.json`.
2. Commit and push the release changes to `main`.
3. Create an annotated tag that exactly matches the package version, for example `git tag -a v1.1.0 -m "v1.1.0"`.
4. Push the tag with `git push origin v1.1.0`.
5. Confirm the **Publish npm package** workflow succeeds and verify the version on npm.

The tag/version guard fails the workflow before publication if they do not match.

## Pull request checklist

Before opening a pull request, confirm that:

- [ ] The change has a focused scope and contains no unrelated files.
- [ ] New behavior or bug fixes include appropriate tests.
- [ ] `npm run verify` passes (format, types, lint, and tests).
- [ ] `npm run pack:check` passes and the package contains the expected files.
- [ ] Affected HUD behavior was verified in a real Pi TUI.
- [ ] Related documentation was synchronized from its source of truth.
- [ ] No `node_modules/`, `.tgz` archives, or sensitive data were committed.