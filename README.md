<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/webgptorg/promptbook/main/design/readme-wordmark-dark.svg" />
    <img src="https://raw.githubusercontent.com/webgptorg/promptbook/main/design/readme-wordmark.svg" alt="Promptbook" width="230" />
  </picture>
</p>

<h1 align="center">AI that keeps working in the tools you already use.</h1>

<p align="center">Run your own AI team in the background on your computer or server.<br />
You control access, set the rules and decide what needs approval.</p>

<p align="center">
  <a href="#quickstart"><strong>Run it locally</strong></a> &nbsp; · &nbsp;
  <a href="https://www.ptbk.io/en#discovery"><strong>Discuss a company deployment</strong></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/webgptorg/promptbook/ff8373e0c9c60f6608055cbd089f8826ee529b23/design/readme/receipt-keeper.png" width="310" alt="Promptbook’s robot checks the receipts in a folder." />
</p>

**“Keep this month’s receipts ready for my accountant.”**

On Monday, a receipt lands in your inbox. On Thursday, the same receipt turns up in a supplier portal. Promptbook checks Monday’s record, flags the duplicate and keeps both originals. On Friday, you get a list of what’s still missing.

## Quickstart

Use Node.js 22.13 or later in the 22.x line, or Node.js 24+, with npm 10+, Git and Chrome, Chromium or Edge.

```sh
npm install --global ptbk
mkdir receipt-desk
cd receipt-desk
ptbk init
```

When asked what the project should do, start with a local example.

> Create a sample receipt register with one duplicate. Flag the duplicate and explain the match. Use local files only. Wait for my review.

Select a harness such as Claude Code or Codex and sign in when prompted. After setup, the **Project Engine** runs in the background. Close the **Project Console** and run `ptbk status` in the project directory to check on it. Use `ptbk pause` to pause at a safe point and `ptbk resume` to continue.

<details>
<summary>Other ways to install</summary>

**Ubuntu shell.** On a clean Ubuntu 24.04 x86-64 server with systemd, open an interactive SSH session with root or sudo access. [Inspect the installer](https://www.ptbk.io/install.sh) or read the [server guide](https://github.com/webgptorg/promptbook/blob/main/deploy/README.md).

```sh
curl -fsSL https://www.ptbk.io/install.sh | bash
```

**Claude Code or Codex.** [Copy the installation prompt](https://www.ptbk.io/en/open-source) and review it before running it.

**Desktop.** [Download for Windows or macOS](https://github.com/webgptorg/promptbook/releases).

**Cloud servers.** Review your provider’s charges before creating a server. On DigitalOcean, paste the startup script into the Droplet form. Azure opens a deployment form. For [AWS EC2](https://github.com/webgptorg/promptbook/blob/main/deploy/README.md#aws), upload the CloudFormation template. Then [finish setup over SSH](https://github.com/webgptorg/promptbook/blob/main/deploy/README.md#finish-setup-over-ssh) and sign in.

[![Set up a DigitalOcean Droplet](https://raw.githubusercontent.com/webgptorg/promptbook/main/deploy/digitalocean/button.svg)](https://github.com/webgptorg/promptbook/blob/main/deploy/README.md#digitalocean)
[![Deploy to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fwebgptorg%2Fpromptbook%2Fmain%2Fdeploy%2Fazure%2Fazuredeploy.json)

</details>

## Write the rules in Book

A `.book` file describes an agent’s ongoing job in plain text. Here’s the agent behind the receipt example.

<img src="https://raw.githubusercontent.com/webgptorg/promptbook/ff8373e0c9c60f6608055cbd089f8826ee529b23/design/readme/receipts.png" alt="Receipt Keeper matches documents by supplier and invoice number, keeps both copies, lists missing receipts on Fridays and asks before contacting a supplier." width="832" />

<details>
<summary>View and copy receipts.book</summary>

```book
AGENT Receipt Keeper
GOAL Keep this month's receipts ready for review.

USE {Receipts inbox}
USE {Supplier portal}

RULE Match by supplier and invoice number.
RULE Flag duplicates and keep both originals.
RULE List missing receipts every Friday.
RULE Ask @User before contacting a supplier.
```

</details>

Connect the inbox and portal separately, configure the weekly schedule and supply a list of expected receipts. `USE` names the connections the agent should use. Enforce access limits in the connected tools and configure approvals for sensitive actions.

[Book language](https://github.com/webgptorg/promptbook/blob/main/specs/book-language/_index.md) · [VS Code extension](https://marketplace.visualstudio.com/items?itemName=promptbook.book-extension)

## Context you can diff

Two suppliers can both issue invoice 184. You can review the fix in Git before the next receipt arrives.

```diff
-RULE Match by invoice number.
+RULE Match by supplier and invoice number.
```

The **Agent–Project–Task (APT) framework** separates the rules that apply every time from the shared records and the work at hand.

| Context | What it holds | Example |
| --- | --- | --- |
| **Agent** | Goal, rules and skills | Receipt Keeper matches a supplier and invoice number together. |
| **Project** | Shared files, decisions and history | Monday’s register lists Acme invoice 184. |
| **Task** | One piece of work and its checks | Compare Thursday’s copy with the register. Flag the match and preserve both files. |

The engine selects the context each task needs. A **skill** can explain how to read the supplier’s portal. A **harness** such as Claude Code or Codex runs the task. **Switching harnesses keeps the project’s rules and history intact.** [Read the APT whitepaper](https://www.ptbk.io/en/whitepaper).

## Work you can hand over

| Responsibility | What you get back |
| --- | --- |
| **Maintain a repository** | A pull request with a proposed fix for a failing build and the checks that ran. |
| **Follow up on email** | A draft reply in the original thread, with unanswered questions flagged. |
| **Collect accounting documents** | A weekly list of missing receipts and suspected duplicates for review. |
| **Prepare podcast content** | Chapters, show notes and draft posts for each new episode, ready for an editor. |

These examples depend on the tools, permissions and checks you configure. Your team can keep working in GitHub, email and the systems it already uses.

## Running on your infrastructure

- **Continuity.** The host must stay on and awake. With startup enabled, running projects can continue after a reboot and startup checks. Paused or stopped projects wait for you. [Startup behavior](https://github.com/webgptorg/promptbook/blob/main/specs/cli/persistence.md)
- **Data.** Choose a local model through Ollama or a remote provider. Remote services receive the inputs they need. Git records project changes. For external actions, check the task trace and the service’s own logs.
- **Review.** Define real checks in `ptbk.json`. The starter check is informational. Decide which actions need a person’s approval before granting access.

| Promptbook App | Promptbook CLI |
| :---: | :---: |
| <img src="https://raw.githubusercontent.com/webgptorg/promptbook/main/design/screenshots/app-tasks.png" alt="The App shows active, scheduled and completed tasks for a sample bakery." width="400" /> | <img src="https://raw.githubusercontent.com/webgptorg/promptbook/ff8373e0c9c60f6608055cbd089f8826ee529b23/design/readme/cli-init.png" alt="The interactive ptbk init command asks what the new project should do." width="400" /> |

## How it compares

In n8n you can build a workflow step by step. In Promptbook you give a team an ongoing responsibility. Claude Code and Codex can handle individual tasks within that team. [Compare Promptbook with other tools](https://www.ptbk.io/en/srovnani).

## Deploying at your company?

Bring one recurring task and the systems it touches. We’ll walk through where Promptbook would run, what access it needs and which decisions stay with your team.

**[Request a discovery call](https://www.ptbk.io/en#discovery)** · [See company examples](https://www.ptbk.io/en)

---

[CLI](https://github.com/webgptorg/promptbook/blob/main/specs/cli/cli.md) · [Specifications](https://github.com/webgptorg/promptbook/blob/main/specs/_main.md) · [Contributing](https://github.com/webgptorg/promptbook/blob/main/CONTRIBUTING.md) · [Security](https://github.com/webgptorg/promptbook/blob/main/SECURITY.md) · [License](https://github.com/webgptorg/promptbook/blob/main/LICENSE.md) · [Releases](https://github.com/webgptorg/promptbook/releases)
