# Project overview

A self-hosted project management tool centered on kanban boards / tickets, with a Wiki, calendar integration,
notifications (email / Slack / web push), an MCP server, and AI agent integration.

- Node.js v24
- Next.js v16
- TypeScript v7 (coexisting with TypeScript v6)
- pnpm v12
- Prisma v7
- Better Auth v1.7
- Tailwind CSS v4
- HeroUI v3
- Zod v4
- next-safe-action v8

## Local instructions

If `CLAUDE.local.md` exists in the repository root, read it at the start of the first task in the session and follow its instructions for this repository.

## Documentation

When investigating or changing a feature or spec, read and update the corresponding docs. The docs are written in Japanese.

docs are split by audience: `guide/` (users), `api/` (external clients), `admin/` (operators), `dev/` (developers). Entry point: [docs/README.md](docs/README.md).

| File                                                                       | Contents                                                                                  |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [README.md](README.md)                                                     | Top-level entry point. Index of all docs                                                  |
| [README.en.md](README.en.md)                                               | English README (overview, quick start)                                                    |
| [docs/README.md](docs/README.md)                                           | Docs entry point (by audience)                                                            |
| [docs/guide/README.md](docs/guide/README.md)                               | List of user docs                                                                         |
| [docs/guide/getting-started.md](docs/guide/getting-started.md)             | Getting started (first 30 minutes, terms, roles and permissions, FAQ)                     |
| [docs/guide/user-guide.md](docs/guide/user-guide.md)                       | How to use each screen                                                                    |
| [docs/guide/ai.md](docs/guide/ai.md)                                       | Connecting MCP, delegating to agents, approvals                                           |
| [docs/api/index.md](docs/api/index.md)                                     | API specification for scripts and custom clients (published as HTML on the product site)  |
| [docs/admin/README.md](docs/admin/README.md)                               | Post-install tasks, admin screens                                                         |
| [docs/admin/installation.md](docs/admin/installation.md)                   | Self-hosted installation, HTTPS                                                           |
| [docs/admin/operations.md](docs/admin/operations.md)                       | Backup / restore, maintenance                                                             |
| [docs/admin/environment-variables.md](docs/admin/environment-variables.md) | Environment variables (quick reference and full list)                                     |
| [docs/admin/notifications.md](docs/admin/notifications.md)                 | Notification settings, Slack App                                                          |
| [docs/admin/git-integration.md](docs/admin/git-integration.md)             | GitHub / GitLab integration webhook setup                                                 |
| [docs/admin/mcp-server.md](docs/admin/mcp-server.md)                       | MCP server exposure settings, token operation                                             |
| [docs/admin/agent-runner.md](docs/admin/agent-runner.md)                   | Installing / configuring automated AI agent operation                                     |
| [docs/admin/command-exec.md](docs/admin/command-exec.md)                   | Remote execution definitions, SSH, permissions                                            |
| [docs/dev/README.md](docs/dev/README.md)                                   | List of developer docs                                                                    |
| [docs/dev/development.md](docs/dev/development.md)                         | Dev environment, build, packages, image build and release, product site                   |
| [docs/dev/screens.md](docs/dev/screens.md)                                 | Screens / APIs and access control                                                         |
| [docs/dev/permissions.md](docs/dev/permissions.md)                         | Permission matrix per operation (screen / human MCP / agent / agent on behalf of a user)  |
| [docs/dev/mcp-tools.md](docs/dev/mcp-tools.md)                             | MCP tools, permissions, Wiki tools, image / file attachment API                           |
| [docs/dev/operations-internals.md](docs/dev/operations-internals.md)       | How backup and maintenance work                                                           |
| [docs/dev/notifications-internals.md](docs/dev/notifications-internals.md) | How notifications work (queue, triggers, channels, Wiki announcements)                    |
| [docs/dev/mcp-server-internals.md](docs/dev/mcp-server-internals.md)       | MCP server authentication and input spec implementation                                   |
| [docs/dev/agent-runner-internals.md](docs/dev/agent-runner-internals.md)   | How automated AI agent operation works                                                    |
| [docs/dev/wiki-internals.md](docs/dev/wiki-internals.md)                   | How the Wiki works (locks, revisions, delete / restore, templates, announcements, search) |
| [docs/dev/command-exec-internals.md](docs/dev/command-exec-internals.md)   | Implementation decisions for remote execution                                             |
| [CONTRIBUTING.md](CONTRIBUTING.md)                                         | Development conventions (branches, commits, PRs, coding rules)                            |
| [site/index.html](site/index.html)                                         | Product site (ja/en). Conventions are in development.md                                   |
| [SECURITY.md](SECURITY.md)                                                 | How to report vulnerabilities                                                             |

# Development conventions

Branch, commit, PR, and coding rules are in [CONTRIBUTING.md](CONTRIBUTING.md). Read and follow it before starting work.

# Checking screens

- Follow the shared [screen-check skill](.claude/skills/screen-check/SKILL.md) with Playwright MCP. See [development setup](docs/dev/development.md#画面の動作確認) for client configuration.
  - Edit the skill only in that file. `.agents/skills/screen-check` just points to it (a plain text file holding the path when Git has `core.symlinks=false`), so do not replace it with a copy
- Keep screen checks to the minimum needed. Not required for minor fixes.
- Run the browser headless (no DISPLAY)
- The dev server must be `http://localhost:3000`. `BETTER_AUTH_URL` is fixed to localhost:3000, so on any other port auth POSTs fail the origin check with 403
- Reuse an existing `pnpm dev` server from the current checkout. Only stop a server you started during this session
- Login is via email OTP. Get the OTP from the `verification` table (`sign-in-otp-<lowercased email>`)
- Dev server log goes to `.work/dev-server.log`, screenshots to `.work/playwright`

# Locale files

- src/locale/index.ts
- src/locale/lang-ja.ts
- src/locale/lang-en.ts

# Files excluded from code review

Keep in sync with `path_filters` in `.coderabbit.yaml`.

- `src/generated/**`
- `prisma/migrations/**`
- `pnpm-lock.yaml` / `skills-lock.json` / `**/*.lock`
- `.claude/**`

# Branches

- Branch from `develop` (the default branch) and open PRs into `develop`. `main` holds release candidates and released versions and is the usual source for edge builds
- For a large feature split into several tickets, create an integration branch `epic/<topic>` from `develop`, then branch from it and open the ticket PRs into it. Merge it into `develop` when all of them are in
- For urgent fixes to a released version, branch as `hotfix/<ticket ID>` from `main` when it matches the latest release tag. If `main` has an unpublished candidate, use `maintenance/v<version>` based on the latest release tag as the hotfix base and PR target. Maintenance edge builds preserve the released schema and migrations
- Details (release PRs, merging a hotfix back into develop) are in [branch workflow](docs/dev/development.md#ブランチ運用)

# Versioning and releases

- The released version is defined by the remote tags (`v<version>` / `stable`). Check with `pnpm release:version`
- After creating a feature branch, run `pnpm release:version --bump`. If the version was bumped, make that alone the first commit (e.g. `v1.0.2 start (DEVUNTU-1)`)
  - With an already-released version, PR CI and the edge build fail (except the PR that merges this repository's main back into develop)
- The edge build (merging the release PR into main and running `Release` manually) is done by a human, or by AI with the `release` skill when asked. Checking the edge image stays with a human

# Self-review before creating a PR

- Before creating a PR, check that it changes 100 files or fewer against its base branch, not counting the files excluded from code review (command in CONTRIBUTING.md). If it exceeds 100, split it into multiple PRs
  - PRs from an integration branch (`epic/<topic>`, whose changes were already reviewed in ticket-branch PRs into it) to develop, and release PRs from develop to main, are exempt
- Before creating a PR, self-review the diff against its base branch, including `main` or the maintenance branch for a hotfix. Release PRs from develop to main need no self-review
- Fix each finding, or decide why not to, before opening the PR. List unfixed findings and the reasons in the PR description
- If you fixed anything during self-review, re-run `pnpm lint` / `pnpm typecheck` / `pnpm test` before opening the PR
- Skip the files excluded from code review (above)

# Replying to PR reviews

- Reply to review comments **only after committing the fix and pushing it to the remote**
  - Review tools (CodeRabbit, etc.) look at the remote, so replying "fixed" after only changing the working tree contradicts what they see
  - "Committed but not pushed" is equally not OK
- Do not rebut unaddressed comments or answer questions while uncommitted changes remain in the working tree either (commit and push first, or stash the changes)

# Next.js

`next dev` manages the block below. Do not edit inside it.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
