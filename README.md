<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/webgptorg/promptbook/reborn/2026-10/design/readme-wordmark-dark.svg" />
    <img src="https://raw.githubusercontent.com/webgptorg/promptbook/reborn/2026-10/design/readme-wordmark.svg" alt="Promptbook" width="570" />
  </picture>
</p>

<h1 align="center">You used to give AI tasks<br />Now it works for you</h1>

<p align="center">
  <a href="#quickstart"><strong>Quickstart</strong></a> ·
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#a-look-inside"><strong>Screenshots</strong></a> ·
  <a href="#deploy-to-your-own-server"><strong>Deploy</strong></a> ·
  <a href="#how-it-works"><strong>How it works</strong></a> ·
  <a href="#documentation"><strong>Docs</strong></a> ·
  <a href="https://www.ptbk.io/en"><strong>Website</strong></a> ·
  <a href="https://www.ptbk.io/en/partnership"><strong>For partners</strong></a>
</p>

<p align="center">
  <a href="https://github.com/webgptorg/promptbook/actions/workflows/publish.yml"><img src="https://img.shields.io/github/actions/workflow/status/webgptorg/promptbook/publish.yml?label=publish" alt="Publish ptbk: status of the latest release" /></a>
  <a href="https://www.npmjs.com/package/ptbk"><img src="https://img.shields.io/npm/v/ptbk?label=ptbk" alt="ptbk on npm" /></a>
  <a href="https://github.com/webgptorg/promptbook/releases"><img src="https://img.shields.io/github/v/release/webgptorg/promptbook?include_prereleases&label=desktop" alt="Desktop and Android downloads on GitHub Releases" /></a>
</p>

Give Promptbook an ongoing responsibility, a goal and your rules. Its agents find useful work, carry it through and ask when a decision needs you. **Your engine runs on your computer or server, with your files and your choice of models.**

<p align="center">
  <img src="https://raw.githubusercontent.com/webgptorg/promptbook/reborn/2026-10/design/screenshots/app-home.png" alt="Promptbook App home of a project: Chatter asks the owner when the bakery closes for Christmas, the Site Maintainer agent is adding a gluten-free loaf to the menu, and recent chats list the agents' conversations." width="900" />
  <br />
  <sub>The Promptbook App for a demo project: agents work on their own and ask you only when a decision needs you.</sub>
</p>

| Readable files | Traceable work | Your choice of AI |
| --- | --- | --- |
| Agents, tasks and conversations are plain text in your project folder. | Review changes in Git and execution evidence in task traces. | OpenAI Codex, Claude Code, GitHub Copilot, OpenCode, Gemini CLI, Qwen Code or local models through Ollama. |

**What could you hand over?** Promote each new podcast episode. Follow up with customers using their CRM history. Investigate and repair an overnight bug. These are illustrative agendas; actual work follows your configured tools, checks and permissions.

## Quickstart

Requires **Node.js 22.13+ in the 22.x line, or 24+**, **npm 10+**, Git and Chrome, Chromium or Edge. Setup guides you through selecting a supported AI tool and signing in. No Node.js? Use a [desktop installer](#install) or the [one-command Ubuntu installation](#clean-ubuntu-vps).

```sh
npm install --global ptbk
mkdir my-agenda
cd my-agenda
ptbk init
```

Describe the work in the initializer. It prepares the project, starts the engine in the background and opens the dashboard. Afterwards:

```sh
ptbk dashboard     # open the controls; closing them leaves the engine running
ptbk chat          # talk to your agents, in a separate terminal
ptbk status        # print one snapshot of the agenda and anything waiting for you
ptbk pause         # finish at the nearest safe point and start no new task
ptbk resume        # continue after a pause
ptbk stop          # finish the current task, then stop
ptbk start         # start a stopped or cloned project again
ptbk help          # every command; ptbk help <command> for details
```

Agents explicitly call you with `+@User` when they need a response, and the dashboard shows what is waiting. [More about running the engine](#running-in-the-background).

## Install

| Where | How | Includes |
| --- | --- | --- |
| **Any OS with Node.js** | `npm install --global ptbk` | The CLI and engine; see [Quickstart](#quickstart) |
| **Ubuntu 24.04 server** | `curl -fsSL https://www.ptbk.io/install.sh \| bash` | Node.js, Git, Chrome and the engine; see [below](#clean-ubuntu-vps) |
| **Windows** | EXE from [GitHub Releases](https://github.com/webgptorg/promptbook/releases) | Optional desktop client (selected by default) with an embedded CLI terminal |
| **macOS** | DMG from [GitHub Releases](https://github.com/webgptorg/promptbook/releases): `arm64` for Apple Silicon, `x64` for Intel | Desktop client, Node.js, npm and the matching engine; Git comes from your Mac |
| **Android (preview)** | ARM64 APK from [GitHub Releases](https://github.com/webgptorg/promptbook/releases) | Local engine, Node.js, Git and Gemini CLI in a foreground service |

The desktop clients use the same engine and initializer as the CLI; closing a window leaves your engines running. Details: [Windows installation guide](https://www.ptbk.io/en/open-source) · [macOS signing and login](apps/desktop/README.md#macos-installation) · [Android setup and signing](apps/android/README.md).

### Clean Ubuntu VPS

On **Ubuntu 24.04 x86-64 with systemd**, run this in an interactive SSH terminal as root or an administrator with sudo:

```sh
curl -fsSL https://www.ptbk.io/install.sh | bash
```

You do not need Node.js, npm or Git installed first. The script uses the [shared server installer](deploy/ubuntu/install.sh), adds the prerequisites and published engine, then opens ordinary `ptbk init` as the `promptbook` user. [Inspect the entry script](https://github.com/webgptorg/ptbk-landing-page-aldaron/blob/main/public/install.sh) · [VPS guide](deploy/README.md#an-existing-vps-including-digitalocean-or-hetzner).

## Deploy to your own server

**A clean Ubuntu 24.04 LTS x86-64 server** with systemd, outbound HTTPS and root or sudo access over SSH needs no preinstalled Node.js, npm, Git, Chrome or AI harness: use the [one-command installation](#clean-ubuntu-vps). Sign-in to Codex or Claude Code is finished on your phone or computer; see the [server guide](deploy/README.md#finish-setup-over-ssh).

Each provider button prepares a paid server in your own account; after preparation, the same command over SSH continues into attended `ptbk init` and AI sign-in. Review the provider's costs before confirming.

[![Set up a DigitalOcean Droplet](deploy/digitalocean/button.svg)](deploy/README.md#digitalocean)

**DigitalOcean:** create an Ubuntu Droplet with your SSH key and paste the prepared startup script. It prepares persistent project storage and private dashboard access. [Open the DigitalOcean setup guide](deploy/README.md#digitalocean); it includes the required script-copy step, as this is not a Marketplace one-click image.

[![Deploy to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fwebgptorg%2Fpromptbook%2Freborn%2F2026-10%2Fdeploy%2Fazure%2Fazuredeploy.json)

**Azure:** creates an Ubuntu VPS with a persistent disk, SSH restricted to your client IP, Node.js, Git, Chrome and the published engine.

**[AWS EC2](deploy/README.md#aws):** upload the prepared CloudFormation template to create a persistent Ubuntu server with the same installer.

On every path the engine runs as a dedicated user, keeps its dashboard private and can resume at boot after initialization. [All installation options](https://www.ptbk.io/en/open-source).

## A look inside

These are unedited screenshots of the Promptbook App, bundled in the desktop client, during the first 35 minutes of a demo project for a fictional neighbourhood bakery. The agents ran on OpenAI Codex; the owner wrote a one-paragraph description and four chat messages.

<table>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/webgptorg/promptbook/reborn/2026-10/design/screenshots/app-chat.png" alt="A chat with Chatter: the owner asks for a Christmas closure notice, Chatter queues a task and asks for the dates, the owner answers and Chatter queues the website update." /></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/webgptorg/promptbook/reborn/2026-10/design/screenshots/app-tasks.png" alt="Tasks of the project: one waits for the owner's answer, one is ready, a weekly website review is scheduled and five tasks are finished, each with its responsible agent." /></td>
  </tr>
  <tr>
    <td><b>Chat.</b> Ask in plain language. Chatter turns agreed work into tasks and asks when it needs a decision.</td>
    <td><b>Tasks.</b> What is running, waiting for you, scheduled and finished, and which agent is responsible.</td>
  </tr>
  <tr>
    <td><img src="https://raw.githubusercontent.com/webgptorg/promptbook/reborn/2026-10/design/screenshots/app-agents.png" alt="Agents of the project: Baker and Site Maintainer created for this project, and the built-in Chatter, Expert, Fixer, Teacher, Tasker, Router and Adam." /></td>
    <td valign="top"><b>Agents.</b> The first task created <i>Baker</i> and <i>Site Maintainer</i> from the project's description. The built-in agents route work, write tasks, repair problems and keep you informed. Each one is a readable <a href="#how-it-works">Book file</a>.<br /><br />The same project is also available in the terminal: <code>ptbk dashboard</code> and <code>ptbk chat</code>.</td>
  </tr>
</table>

## How it works

![The dashboard controls an independent engine. The engine coordinates agents and tasks, records file changes in Git, and uses your selected models and tools.](https://raw.githubusercontent.com/webgptorg/promptbook/reborn/2026-10/design/readme-engine.svg)

**Agent → Project → Task.** Agents keep the goals and rules; the project holds context; tasks record concrete work. This is the [APT Framework](specs/whitepaper.md).

A project is an ordinary Git repository:

```text
my-agenda/
├── agents/       who works: goals, rules and teams, as .book files
├── tasks/        concrete work and its results
├── chats/        conversations between you and the agents
├── traces/       execution evidence for each task (not committed by default)
├── report.book   the project brief, kept up to date by Chatter
└── ptbk.json     configuration: tools, checks, synchronization
```

Agent definitions are ordinary editable text:

```book
AGENT Product caretaker

GOAL Keep the product reliable and easy to maintain.
RULE Run the project's checks before reporting a fix.
RULE Ask before publishing outside the agreed release policy.
OPEN Learn better methods; the GOAL and both RULEs stay as written.
```

Edit these files with [Book language support for VS Code](https://marketplace.visualstudio.com/items?itemName=promptbook.book-extension), [built and released with the engine](extensions/vscode/README.md).

`OPEN` with its limits, or `CLOSED`, is an [anchor](specs/concepts/anchoring.md): a user-fixed rule whose meaning the agents cannot change themselves, even while their methods evolve. You can still change it. Anchors limit what agents may rewrite; they do not make every AI output correct.

Set real project checks in `ptbk.json`; the initializer's placeholder is informational. Git tracks file changes, not every external action. External models and services receive the inputs you authorize.

## Running in the background

- **Always on.** The engine machine must stay available. By default, persistent project services return at OS startup: an agenda that was running can continue after checks; one you paused or stopped returns paused until you resume it. [Startup behavior](specs/cli/persistence.md)
- **Private by default.** The browser dashboard and API are available only on that computer through a loopback address, with no pairing step. [Local API access](specs/cli/api.md)
- **Attention.** Viewing a `+@User` message clears its shared attention indicator while the question keeps waiting. In a project terminal dashboard or `ptbk chat`, **Ctrl+N** toggles **Sounds & notifications (experimental)** for the project's open clients. Effects start Off, follow your last-used client and pause for ten seconds after input. Native delivery depends on OS permissions; exact terminal activation needs a verified Kitty notification connection. [Attention and notifications](specs/cli/notifications.md)
- **Updates.** A background engine [updates itself](specs/cli/updates.md) when it has no other work: stable minor and patch releases of its major version, or a running prerelease to its stable release. It never installs a version your `ptbk.json` `updates` pin or range excludes, or one that needs a newer Node.js than your host runs, and you can switch it off on the dashboard's System page. Release signing and rollout delays are still being agreed with the platform, so your host access and backups still matter.

## App, engine and support

This repository is the **self-hosted engine**. The upcoming **Promptbook app** adds convenient remote control through an end-to-end encrypted relay connection, separate from the engine's local dashboard. [Register interest](https://www.ptbk.io/en) or [deploy Promptbook for your clients](https://www.ptbk.io/en/partnership).

The [first-App specification](specs/app/integration.md) focuses on App-started VPS setup, project chat and native start/pause/stop controls. It also defines later extensions without claiming they are shipped.

## Documentation

| Topic | Where |
| --- | --- |
| Every command and option | `ptbk help` · [Command reference](specs/cli/cli.md) |
| Writing agents, tasks and chats | [Book language](specs/book-language/_index.md) · [Dictionary](specs/dictionary.md) |
| The whole system | [Specifications](specs/_main.md) · [APT whitepaper](specs/whitepaper.md) |
| Servers and providers | [Deployment guide](deploy/README.md) |
| Brand assets | [Design](design/README.md) |
| What changed | [Changelog](CHANGELOG.md) |
| Helping out | [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Issues](https://github.com/webgptorg/promptbook/issues) |

A star, a reproducible issue or a contribution helps us build Promptbook. See the **[engine licence and proposed commercial terms](https://www.ptbk.io/en/licence)** ([česky](https://www.ptbk.io/cs/licence)). The proposed terms are not yet effective; the [notice accompanying this distribution](LICENSE.md) and any agreement actually accepted govern your rights.

Pre-Reborn: [legacy version 0.114.0-51](https://github.com/webgptorg/promptbook/tree/7ab4af6862d81a7e8b2a1ce8522f79bb2cd37231).
