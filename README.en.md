# Devuntu

[![CI](https://github.com/playree/devuntu/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/playree/devuntu/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/playree/devuntu)](LICENSE)
[![Docker Pulls](https://img.shields.io/docker/pulls/playree/devuntu)](https://hub.docker.com/r/playree/devuntu)
[![Release](https://img.shields.io/github/v/release/playree/devuntu)](https://github.com/playree/devuntu/releases/latest)

English | [日本語](README.md)

Website: https://playree.github.io/devuntu/en/

Devuntu is a self-hosted project management tool centered around Kanban-style board/ticket management,
featuring a Wiki, calendar integration, email / Slack / web push notifications, MCP / AI agent integration and remote execution.

**Why Devuntu**

- **AI agents as assignees**  
  Assign a ticket to Claude Code / Codex / OpenCode and, once an approver picks the agent mode (plan first or auto),
  it gets processed, even while you sleep. Plans and reports stay on the ticket, where humans can approve them or send them back
- **Built-in MCP server**  
  Create, update and report on tickets from the AI tools you already use, with your own permissions.
  Per-board premises (repository, conventions) reach the AI too
- **Self-host with one `compose.yaml`**  
  Runs with Docker Compose and keeps your data on your own server. MIT licensed, with no seat limits or fees

**Try it** (details in [Quick start](#quick-start))

```sh
mkdir devuntu && cd devuntu
curl -fsSLO https://raw.githubusercontent.com/playree/devuntu/stable/compose.yaml
docker compose run --rm tools setup-env   # generate the configuration interactively
docker compose up -d --wait
# right after starting, open <BETTER_AUTH_URL>/start and register the first administrator
# (until then, anyone who can reach this page can register)
```

> [!NOTE]
> **The detailed documentation (`docs/`) is available in Japanese only.**
> Translation tools and AI have become accurate enough that we keep Japanese as
> the single source of truth, rather than maintaining versions in several languages.
> This README covers the overview, the steps to get started and a short tour of each feature.
> For the details, please use a translation tool or an AI assistant with the linked documents.
>
> The application UI itself is available in both English and Japanese.

---

![Dashboard (English)](docs/images/dashboard-en.webp)

---

- [Features](#features)
- [Background](#background)
- [Quick start](#quick-start)
  - [Requirements](#requirements)
  - [Services](#services)
  - [1. Place compose.yaml](#1-place-composeyaml)
  - [2. Generate the configuration files](#2-generate-the-configuration-files)
  - [3. Start](#3-start)
  - [4. Create the first administrator](#4-create-the-first-administrator)
  - [5. Sign in](#5-sign-in)
  - [Updating](#updating)
  - [After installation](#after-installation)
- [Integrations](#integrations)
- [Operations](#operations)
- [Using Devuntu](#using-devuntu)
  - [Boards and tickets](#boards-and-tickets)
  - [Wiki](#wiki)
  - [GitHub / GitLab](#github--gitlab)
  - [Calendar and free/busy sharing](#calendar-and-freebusy-sharing)
  - [UI language](#ui-language)
  - [Notifications](#notifications)
  - [Working with AI](#working-with-ai)
  - [Remote execution](#remote-execution)
- [Documentation](#documentation)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

## Features

- Kanban boards and tickets (boards, tags, assignees, priorities, due dates, comments, mentions)
  - Parent/child and related tickets, acceptance criteria, per-board ticket templates and change history
  - Attach files to descriptions and comments, with a list of attachments per ticket
  - Write descriptions and comments in Markdown, including mermaid diagrams, syntax-highlighted code, GitHub-style alerts and footnotes
  - Filter the board and the ticket list down to the children or related tickets of a given ticket
  - Export a ticket or a plan / report as PDF or HTML
- A Wiki for hierarchical documents (permissions per space, tags, search, page templates, copying an existing page, page history and restore), which AI can also read and write over MCP
  - Design document pages in the [Markdown Design Doc Viewer](https://github.com/playree/markdown-design-doc-viewer) format
    (diagrams linked to their step headings, item tables, document headers), viewed and edited in place
  - Announcement spaces that keep notices by date, and post them to a Slack channel right away or at a scheduled time
- Google Calendar integration, and sharing your free/busy time through a public URL that needs no sign-in
- Email / Slack DM / web push notifications for mentions, assignee changes, AI agent run results, auto-completion held on merge and due date reminders,
  and Slack channel notifications per team board (tickets created / completed, assignee changes, agent run results, auto-completion held on merge, announcements)
- An MCP server, so AI agents can work on tickets and the Wiki with your own permissions
  - Supports CIMD and DCR for browser authorization and Bearer and DPoP for OAuth access tokens
  - Personal tokens can be issued as read-only, and administrators can review everyone's tokens and revoke them
  - Clients that support MCP Events can subscribe to tickets being started, completed, commented on, or waiting for your reply from an agent (webhook delivery, which ChatGPT uses, must be enabled by an administrator)
  - Clients that support MCP skill delivery (the Skills extension) receive the markdown-design-doc skill, the same version the Wiki uses for design document pages
  - Clients that support MCP Apps (protocol 2026-07-28) show tickets, kanban boards, and Wiki pages as views inside the chat
- AI agents can be registered as assignees and process their assigned tickets automatically
  (currently `Claude`, `Codex`, and `OpenCode` are supported)
  - Agents can split a large ticket into child tickets; once you approve the proposal, they work through the children in order
  - Per-board AI context (target repository, conventions, terms) delivered to MCP clients and agents as `boardContext`
  - Per-board knowledge (curated by users) and memory (recorded by AI while working), shared by members and AI:
    only an index is delivered and AI reads the content it needs
  - Administrators can delegate permissions to an agent through a proxy user (a human user), letting it create boards and change their settings,
    change the agent mode, edit knowledge, post announcements and delete Wiki pages with their subpages, each checked against the proxy user's permissions
- Link GitHub / GitLab (including self-hosted) branches, pull requests and commits to tickets,
  showing the PR status and CI results. Tickets can be completed automatically on merge
  (held while acceptance criteria are unmet),
  and CI failures or PR/MR review comments can send the ticket back to the agent automatically
- Run predefined jobs on remote servers and follow the output in real time
- Email OTP or password (with two-factor authentication), passkeys and Google sign-in
- Can act as an OAuth provider
- English / Japanese UI

![Kanban board](docs/images/board.webp)

## Background

It started as a collection of features I wanted for solo and small-team development.
As AI-assisted development became common during its development, Devuntu has also been optimized for working with AI agents.
Devuntu itself is developed with AI, but not everything is left to AI: humans review and adjust the work,
and the AI agent features are designed around that same premise (a human check in the loop).

Design principles:

- **Simple features and UI**, starting from what is comfortable to use day to day
- **The latest libraries and frameworks**, as Devuntu also serves as a development prototype
- **Built for AI-assisted development** from the start, not MCP bolted on afterwards
- **Continuous updates**

## Quick start

Devuntu is distributed as a Docker image and runs with Docker Compose.
The full guide (in Japanese) is [docs/admin/installation.md](docs/admin/installation.md).

### Requirements

- A host running Docker **Engine 25.0+** and Docker **Compose v2.24+**
- **Memory: 2 GB minimum, 4 GB recommended** (when pulling the published image)
- The URL users will open Devuntu with. It is set as `BETTER_AUTH_URL` and **must exactly match the
  origin actually served**, otherwise sign-in requests are rejected by the origin check
- For HTTPS: DNS and a reverse proxy (or load balancer) that terminates TLS and forwards to port 3000.
  `compose.yaml` only exposes plain HTTP on port 3000. Allow request bodies of **11 MiB or more** for file attachments
  (10 MiB by default; if you raise `ATTACHMENT_MAX_SIZE_MB`, allow that value + 1 MiB.
  nginx `client_max_body_size` defaults to 1 MB)
- **A way to send email** (SendGrid / sendmail / SMTP). In the minimal setup, email OTP is the only way to sign in.
  For a trial, `MAIL_SEND=debug` prints the OTP to the server log instead

### Services

| Service   | Role                         |
| --------- | ---------------------------- |
| `devuntu` | The application (Next.js)    |
| `db`      | Database (PostgreSQL)        |
| `s3`      | File storage (SeaweedFS, S3) |

`tools` is a one-off service for generating configuration, backup/restore and maintenance mode.
It does not start with `docker compose up`.

### 1. Place compose.yaml

Put [`compose.yaml`](https://github.com/playree/devuntu/blob/stable/compose.yaml) from this repository in any writable directory (e.g. `/opt/devuntu`).
**This is the only file you need**; cloning the repository is not required.

### 2. Generate the configuration files

In that directory, run:

```sh
docker compose run --rm tools setup-env
```

It asks for the settings interactively and generates `.env.docker` (application),
`.env.db` (PostgreSQL) and `seaweedfs-s3.json` (object storage credentials).
On the first run it asks for the language first; choose English to get English prompts
and an English default UI (`DEFAULT_LOCALE`).
Secrets such as `BETTER_AUTH_SECRET` and the database password are generated for you.
You can run it again later to change settings; the current values are offered as defaults.

> [!WARNING]
> The database password cannot be changed after the first start. PostgreSQL keeps the password
> it was initialized with, even if you edit `.env.db` later.

All environment variables are listed in [docs/admin/environment-variables.md](docs/admin/environment-variables.md).

### 3. Start

```sh
docker compose up -d --wait
```

Database migrations run automatically on startup. Check that it is up:

```sh
docker compose ps
curl -s http://localhost:3000/api/health
# => {"status":"ok","timestamp":"..."}
```

### 4. Create the first administrator

Open `<BETTER_AUTH_URL>/start` in a browser and register the first administrator (name and email address).
This page is only available while there are no users, so **do this right after starting**.
Further users are added by an administrator at `/admin/users`.

### 5. Sign in

Sign in at `<BETTER_AUTH_URL>/auth/signin` with the email OTP.
If no email arrives, review the `MAIL_SEND` settings. With `MAIL_SEND=debug`, the OTP is written to
`docker compose logs devuntu`.

### Updating

Pull the new image first, then block users with maintenance mode, take a backup and start the new version.
Users stay blocked until you have checked the new version, so nothing written after the backup can be lost if you have to roll back:

Run the commands one at a time and go on only when each one succeeds:

```sh
docker compose pull                                       # pull the new image (users are not blocked yet)
docker compose run --rm tools maintenance on              # block users
docker compose run --rm tools full-backup --maintenance   # wait for connections to close, then back up (stays on)
docker compose up -d --wait                               # start the new image (migrations run automatically)
docker compose logs devuntu                               # check the startup
```

If the backup or the startup fails, leave maintenance mode on, fix the cause and run that step again.
Administrators cannot open the UI during maintenance either, so check the logs and `/api/health` first, and only then unblock users:

```sh
docker compose run --rm tools maintenance off
```

Details (in Japanese): [docs/admin/operations.md](docs/admin/operations.md#まずはこれだけ).

`compose.yaml` uses the `stable` tag: a release that has been confirmed to work for a while after it was published.
Use `latest` for the newest release, or `<version>` (e.g. `1.2.1`) to pin a version.
Images are available for linux/amd64 and linux/arm64 (arm64 from 0.9.3 onward).

### After installation

Typical next steps are adding users and groups, enabling integrations at `/admin/settings`, and creating boards.
The checklist (in Japanese) is in [docs/admin/README.md](docs/admin/README.md#導入後にやること).

## Integrations

All of them are optional. Each is enabled once its requirements are met (after changing environment variables, recreate the container with `docker compose up -d`; `docker compose restart` does not reread `.env.docker`);
Google and Slack additionally need to be enabled by an administrator at `/admin/settings`.

| Integration      | Requires                                                                    | Enables                                                                                                   |
| ---------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Email            | `MAIL_SEND` / `MAIL_FROM`                                                   | Email OTP sign-in and email notifications                                                                 |
| Google           | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                                 | Google sign-in and the calendar                                                                           |
| Slack            | The `SLACK_*` variables                                                     | Slack DM notifications, channel notifications for boards and Wiki announcements, and ticket URL unfurling |
| Web push         | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`                                    | Push notifications to browsers and phones                                                                 |
| GitHub           | Nothing (a secret is issued per repository in the board settings)           | PR status and CI results, auto-complete on merge, send back to the agent on CI failure / review           |
| GitLab           | `GITLAB_URLS`                                                               | MR status and CI results, auto-complete on merge, send back to the agent on CI failure / review           |
| MCP              | Nothing for token access. Enable CIMD or DCR for browser authorization      | Connections from MCP clients to `<BETTER_AUTH_URL>/api/mcp`                                               |
| AI agents        | Creating an agent and issuing a token at `/admin/agents`                    | Automatic ticket processing by agents                                                                     |
| Remote execution | `COMMAND_EXEC_ENABLED=true`, definition files, an SSH key and `known_hosts` | Running predefined jobs on remote servers from the UI                                                     |

Details (in Japanese): [installation](docs/admin/installation.md#外部サービス連携任意),
[notifications](docs/admin/notifications.md), [GitHub / GitLab](docs/admin/git-integration.md), [MCP server](docs/admin/mcp-server.md),
[AI agents](docs/admin/agent-runner.md), [remote execution](docs/admin/command-exec.md).

## Operations

The database and uploaded images are stored separately, so **always back them up as a pair**:

```sh
docker compose run --rm tools full-backup   # add --maintenance to block access while backing up
docker compose run --rm tools full-restore backup/full_YYYYMMDD_HHMMSS
docker compose run --rm tools maintenance on|off
```

See [docs/admin/operations.md](docs/admin/operations.md) for the procedures and scheduled runs.

## Using Devuntu

A short tour of each feature. The guides for users (in Japanese) start at [docs/guide/getting-started.md](docs/guide/getting-started.md).

### Boards and tickets

Kept deliberately simple:

- One project = one board, plus a private board for each user
- Four fixed statuses (backlog / to do / in progress / done) and four fixed priorities (urgent / high / medium / low)
- Tags for permanent categories (e.g. feature, bug); for temporary groupings such as a release, create a `v1.0.0 release` ticket and link the tickets to it
- No sprints: set due dates and filter by them
- Markdown editing with [MDXEditor](https://mdxeditor.dev/)

### Wiki

A place for specifications, procedures and design documents that outlive tickets. Pages are arranged hierarchically per space,
with page history, tags, search and page templates (with placeholders such as `{{date}}`).
A new page can also be created as a copy of an existing one, keeping its content, kind and tags.
Each space has its own visibility and roles (owner / editor / viewer) for users, groups and boards.
Announcement spaces keep notices newest first and post them to Slack. When a space is assigned to a board,
AI agents with access to the space can find it while working on the board's tickets and search and read its pages over MCP.
Writing requires the editor or owner role and an unarchived space.
See [user guide: Wiki](docs/guide/user-guide.md#wiki).

### GitHub / GitLab

Map a board to repositories and the branches, pull requests (merge requests) and commits are linked to tickets,
with the PR status and CI results shown on the ticket. Tickets can be completed on merge, and CI failures or review comments
can send the ticket back to the agent. Webhook setup: [docs/admin/git-integration.md](docs/admin/git-integration.md).

### Calendar and free/busy sharing

After linking a Google account, `/cal` lets you set up free/busy sharing (your events are not shown there).
Turning sharing on issues a **public URL that needs no sign-in**, showing only when you are busy, not what you are doing.

### UI language

The UI is available in English and Japanese. Switch with `lang` in the side menu; while signed in, the choice is saved to your account.
On the first visit the browser language is used, falling back to `DEFAULT_LOCALE` (English if unset).

### Notifications

Mentions, assignee changes, AI agent run results, auto-completion held on merge and due dates (the day before and the day itself)
can be sent by email, Slack DM and web push. **Notifications are off by default**: each user turns on the events and channels
they want under "Notification settings" at `/account` (Slack DM also needs the user's own Slack account link,
and web push a subscription on each device). Team boards and announcement spaces can also post to Slack channels.
Admin setup: [docs/admin/notifications.md](docs/admin/notifications.md).

### Working with AI

- **MCP server** — connect your AI tool to `/api/mcp` to search, create and update tickets and Wiki pages with your own permissions.
  Comments can be posted as a plan (`type=plan`) or a report (`type=report`), and results against acceptance criteria are recorded.
  Ask "work on this ticket" with its URL, and the AI posts a plan, does the work and reports on the ticket.
  After brainstorming a design, the AI can also create the board (with its AI context and tags) and file the tickets,
  and an agent's approver can set the agent mode from there
- **AI agents as assignees** — assign a ticket to an agent and have its approver choose the agent mode:
  **auto** (the agent processes the ticket and posts a report) or **plan first** (the agent posts a plan,
  you reply with "go ahead" or "change this", and it continues). Large tickets can be split into child tickets that the agent works through in order,
  and CI failures or review comments can send a reported ticket back to the agent
- **Shared input for AI** — the board's **AI context** (rules for every ticket on the board, for both MCP and agents),
  an agent's **custom instructions** (rules for that agent), and the board's **knowledge** (curated by users)
  and **memory** (recorded by AI), of which only an index is delivered
- **Setting up an agent** — on the host that runs the agent (a separate Ubuntu instance is recommended), install the `Claude`, `Codex` or `OpenCode` CLI,
  register Devuntu's MCP server, and tell it "set up a new devuntu agent". The setup is interactive;
  an administrator issues the agent token at `/admin/agents`. The agent polls Devuntu, so no inbound ports are needed.
  See [docs/admin/agent-runner.md](docs/admin/agent-runner.md)
- **Approvals** — approvers review and approve their agents' tickets at `/agents`,
  where they also manage the agent's automatic operation, custom instructions, monthly usage and run history

How to connect and use: [docs/guide/ai.md](docs/guide/ai.md).

### Remote execution

Run server tasks such as deployments or batch jobs from the UI. It is not a free-form remote console:
it runs the commands (shell scripts) defined in a YAML file on the server against the defined SSH targets,
with parameters entered in the UI. The output streams in real time and is kept as history.
See [docs/admin/command-exec.md](docs/admin/command-exec.md).

## Documentation

The following documents are in Japanese.

| Document                                                                   | Contents                                                               |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [docs/README.md](docs/README.md)                                           | Entry point: which pages to read, by audience                          |
| [docs/guide/README.md](docs/guide/README.md)                               | For users: page list                                                   |
| [docs/guide/getting-started.md](docs/guide/getting-started.md)             | Getting started: the first 30 minutes, terms, roles, FAQ               |
| [docs/guide/user-guide.md](docs/guide/user-guide.md)                       | How to use each screen                                                 |
| [docs/guide/ai.md](docs/guide/ai.md)                                       | Connecting AI tools (MCP) and handing tickets to AI agents             |
| [docs/api/index.md](docs/api/index.md)                                     | API specification for scripts and custom clients (published as HTML)   |
| [docs/admin/README.md](docs/admin/README.md)                               | For operators: page list, what to do after installation, admin screens |
| [docs/admin/installation.md](docs/admin/installation.md)                   | Self-hosting setup, HTTPS (reverse proxy), integrations                |
| [docs/admin/operations.md](docs/admin/operations.md)                       | Backup / restore and maintenance                                       |
| [docs/admin/environment-variables.md](docs/admin/environment-variables.md) | Environment variables                                                  |
| [docs/admin/notifications.md](docs/admin/notifications.md)                 | Notification settings and Slack App setup                              |
| [docs/admin/git-integration.md](docs/admin/git-integration.md)             | GitHub / GitLab integration (webhooks)                                 |
| [docs/admin/mcp-server.md](docs/admin/mcp-server.md)                       | MCP server: exposure settings and tokens                               |
| [docs/admin/agent-runner.md](docs/admin/agent-runner.md)                   | Running AI agents automatically: setup and operation (Devuntu Agent)   |
| [docs/admin/command-exec.md](docs/admin/command-exec.md)                   | Remote execution (definitions, SSH, permissions)                       |
| [docs/dev/README.md](docs/dev/README.md)                                   | For developers: page list (development, screens, internals, MCP tools) |

## Development

Built on Node.js v24, Next.js v16, TypeScript v7 (alongside v6), pnpm v12, Prisma v7, Better Auth v1.7, Tailwind CSS v4, HeroUI v3, Zod v4 and next-safe-action v8,
keeping up with the latest libraries.

```sh
pnpm test       # vitest
pnpm lint       # eslint
pnpm typecheck  # tsgo
pnpm build      # build check
```

The development setup is in [docs/dev/development.md](docs/dev/development.md) (in Japanese). Pull requests are reviewed with [CodeRabbit](https://www.coderabbit.ai/).

## Contributing

Issues and pull requests are welcome, in English as well. See [CONTRIBUTING.md](CONTRIBUTING.md).
Translations into other UI languages are welcome too; the steps are in [Adding a language](CONTRIBUTING.md#言語の追加).
Please do not report vulnerabilities in public issues; follow [SECURITY.md](SECURITY.md) instead.

## License

[MIT License](LICENSE)

Copyright (c) 2026 Devuntu Contributors
