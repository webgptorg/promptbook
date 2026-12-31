# Project configuration and precedence

[Main specification](../_main.md) · [Configuration migrations](configuration-migrations.md) · [Tools](tools.md) · [Naming](../coding-standards/naming.md)

`ptbk.json` in the selected project directory is the human-readable, Git-versioned configuration for Promptbook. It describes project choices, not machine runtime state. There is no user-level Promptbook settings file shared across projects: references to global configuration mean this project-wide file. Shared executable/native login stores, reusable browser profiles and inference-runtime/model stores are resources, not another Promptbook configuration layer. The protected host resource registry records discovery/ownership/capacity rather than project defaults. `.ptbk/` remains ignored runtime storage; task evidence lives separately in root-level `traces/`. The root includes `promptbookVersion`, ordered `tools`, `isAutoSync` (default false) and the optional `limit` object for project-engine health thresholds.

`promptbookVersion` records the initializing/last-migrating engine version. Apply the shared [version/migration contract](configuration-migrations.md), including the fixed baseline for absent versions, rather than treating a version as arbitrary metadata. All Promptbook-owned JSON keys are lower camelCase, all boolean properties begin with `is`, user tool identifiers are kebab-case and fixed enum values are SCREAMING_SNAKE_CASE. Known spelling errors are normalized and committed; ambiguous configuration uses [automatic repair](../concepts/automatic-repair.md).

## Resolution and effective state

Resolve each supported setting from engine defaults, then the selected project's explicit `ptbk.json`, then explicit CLI overrides. Omitted values inherit; false, empty and disabled values are not omission. Harness API credentials use [environment references](environment.md), not a second project configuration file. Website login credentials instead use [Wallet](wallet.md); encryption material never belongs in ptbk.json or environment references.

Configuration covers named browser/harness/native desktop tools, checks, [trace settings](trace-configuration.md), operating/update policies and optional synchronization. A task's explicit requirements constrain selection; they are not lower-priority defaults to overwrite. Multiple browsers and harnesses coexist with optional native desktop access in `tools`; the old singleton browser and separate harness map are [migrated](tools-migration.md), not retained as competing live configuration sources.

Project-scoped paths resolve relative to the project; CLI paths resolve relative to the invocation directory. Managed-global browser profiles resolve per OS user, not as Git-versioned absolute machine paths. Existing/custom paths follow explicit ownership checks. Do not inherit another project's configuration merely because it is an ancestor or contains the installation. Preserve unrelated fields and diagnose problems at their actual location.

Load/revalidate before every task and refresh promptly during work and waits. File edits, another terminal's tool command and dashboard saves become effective without restart. New tools can serve current work; changes to an already acquired browser/harness retain its current use only under [runtime consistency](tool-runtime.md). Computer Control disable/remove revokes existing input and observation immediately. Genuine startup-only placement/HTTP settings may still require restart and are labelled as such; that is not permission to make all configuration startup-only.

The optional `language` tag (for example `cs`, `fr` or `pt-BR`) sets the default for newly authored project content. Initialization infers it from the owner's initial brief when clear, without an extra setup question. On start, an older project without the setting can adopt it from its saved original brief if the engine detects one clear language locally. Set `language` explicitly to change the default, or use `null` for no preference. The web and terminal UI locales are separate.

## Persistence boundaries

Invocation-only CLI overrides and generic temporary runtime controls do not rewrite defaults. Explicit saves are scoped authoring operations. **Tool management is explicitly saved management**, not a temporary runtime-control variant: its changes commit immediately and publish their new revision to the engine. Configuration migrations and deterministic normalization also create their own scoped audit commits, excluding task work. A no-op/read-only load does not commit.

Recovery may retain a particular active use's effective settings without restoring an obsolete whole-project snapshot. A new invocation resolves its own overrides. Init's automatic start preserves applicable explicit workflow overrides. Show effective values and their sources without secrets, and distinguish saved state, active retained use, pending changes and restart-only settings.

## Concurrent work

There is no shared fixed or configurable task/chat work-count limit. One started unfinished task per agent, real host/provider resources, task conditions and per-file ownership follow [concurrency](concurrency.md). Several agents may each run a task while serving multiple chats. Do not emit a five-slot default in generated configuration or help.

The former `execution.maxConcurrentWork` is obsolete compatibility input, not an active scheduling constraint. Preserve its historical value/provenance during normal configuration migration, diagnose it as obsolete and remove it from effective configuration without silently capping work. Read-only inspection never rewrites the file. No other resource setting is a renamed shared slot count.

## Engine update policy

`updates.isAutoUpdateEnabled` defaults to `true`. Optional `updates.versionRange` is an npm-style allowed range or exact pin. Omission allows stable minor/patch within the current major, including zero-major minors. A currently selected prerelease may advance on its existing prerelease line until its stable release; stable installations never enter prereleases automatically. Range and prerelease rules, exact pins, shared-global restrictions and policy audit are defined together in [engine updates](updates.md). Do not derive update permission from `promptbookVersion`, which records migration state rather than the allowed future range. Policy saves use the shared engine operation and a scoped commit; no extra init question is required.

## Health limits

`limit` contains the project-specific preventive resource thresholds used by the [Health sub-engine](health-sub-engine.md):

- `limit.disk`: minimum preferred free disk capacity, in MiB; default 500.
- `limit.memory`: minimum preferred available memory, in MiB; default 512. Available memory is usable available RAM plus usable available swap.

Omitted values inherit the engine defaults. Zero is a valid explicit value and disables only that preventive soft threshold. Negative/invalid values are rejected. RAM and swap are still reported separately.

These settings define **soft** health boundaries only. There is no configurable hard disk/memory limit: actual resource exhaustion is a hard health condition determined from the operating system. Health uses bounded hysteresis/debounce when deciding that a below-limit incident has recovered; those runtime incident details are not persisted configuration.

## Traces, synchronization and access

Save `traces.isCommitted`, `traces.isVideoIgnored` and `traces.isVideoRecordingEnabled` from the Traces step. Defaults are `false`, `true` and `false` respectively; [trace configuration](trace-configuration.md) defines storage and legacy video-ignore precedence. Optional browser recordings stay in the ignored local trace directory and never join new result commits. Recording is independent of technical trace inclusion and applies only to attributable activity of the selected browser tool.

`computer.isRecordingEnabled` defaults to `false` and applies live. Explicit opt-in stores bounded local desktop screenshots in ignored `.ptbk/` storage, never Git; it excludes owner-view screenshots and does not enable desktop video. The desktop tool record itself contains only common fields. See [Computer Control](computer-control.md) for permissions, control and recording boundaries.

`isAutoSync` is the single saved opt-in for ongoing pull/push through the repository's existing origin and current branch; remote/branch definitions stay in Git, not duplicate JSON fields. New initialization asks, while migrated projects default off. See [Git synchronization](git-synchronization.md).

Loopback HTTP serves the local API and graphical renderer under [local authentication](api.md#independence-and-security). The direct [standalone browser entry](dashboard.md#standalone-entry-deprecation) is deprecated. Use `server.isEnabled` and optional `server.port`, with CLI `--no-server`/`--port` invocation overrides. Runtime URLs/processes and local credentials are not versioned defaults. This policy is independent of Git autosync.

The deterministic configuration migration retires `server.tunnel` and `service.qr`/`service.isQrShown` without inspecting their values, contacting providers or installing software. Current-version configurations containing these obsolete fields receive the same deterministic normalization; read-only inspection previews it without writes. Preserve local server enablement/port, persistence and unrelated settings. Saved launch overrides for removed settings are ignored. Existing ignored authentication files are inert and need not be deleted.

## Initialization and checks

Init uses the same tool operations but keeps its simple selection UX; it does not ask users to design account pools or fallback chains. Preserve existing selections, profiles, native logins and explicit false values. New browser defaults remain the dedicated reusable global Promptbook profile, not personal Chrome. New configurations also contain enabled `COMPUTER_CONTROL`/`NATIVE`; existing projects receive it once through the `0.119.0-97` migration. Missing native permissions never block init, and reinitialization never recreates a deliberately removed desktop record.

Init no longer asks for a checking command. Preserve an existing real `execution.check`; when absent, save an explicit successful informational placeholder such as `echo "Configure project checks in ptbk.json execution.check"`. It is not evidence of real validation and does not block bootstrap. A supplied `init --check COMMAND` can fill the missing choice without a question; existing valid defaults and temporary overrides retain their precedence. See [checks](checks.md) and [initialization](initialization.md).

Model/thinking defaults come from harness plugin code, never per-instance tool settings. Agent/task/chat execution requirements use the shared [MODEL](../book-language/commitments/model.md) contract. Explicit CLI choices become requirements for the relevant operation; they cannot relax existing agent/task constraints.

Local inference uses named `INFERENCE_RUNTIME` tools and harness `inferenceRuntime` references, with explicit `authentication: NONE` where supported. Discovery state and downloaded-model inventory are not project settings or per-tool model allowlists. Adding local support preserves existing subscription/API tools and Book requirements; it does not convert all agents to local execution. See [inference runtimes](inference-runtimes.md).

## Project decision autonomy

`decisionAutonomy.mode` is `CAUTIOUS`, `BALANCED` (default), or `AUTONOMOUS`. Optional `lowImpact`, `highImpact` and `sampleSize` overrides are scoped to this project, never individual agents. The effective policy is shared by CLI, App and engine; see [Decisions](decisions.md#autonomy) for thresholds and safety. Changes persist in this versioned configuration and apply live.
