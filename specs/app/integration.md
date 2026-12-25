# Remote App integration and version-zero scope

[Main specification](../_main.md) · [App connection](connection.md) · [Project model](../concepts/project-model.md) · [Local API](../cli/api.md) · [VPS onboarding](../cli/vps-onboarding.md) · [Engine updates](../cli/updates.md)

This is the target product contract for integrating the Reborn engine with the Promptbook App (`webgptorg/app`). Its technical contract is the platform's engine-integration guide and contract packages; the [App connection](connection.md) defines how Reborn maps them onto projects and which parts exist. It does not replace the existing local authentication boundary. The first release prioritizes one working optimistic path: **App → installation on a VPS → project initialization → autonomous work and chat control**. The terminal dashboard describes the longer-term engine surface, not a requirement to reproduce every page in the first App.

## Ownership and the simple host service

Each project engine owns one concrete project directory, work scheduling, execution, recovery and self-update. A host may run many engines using global and/or project-local installations and different loaded versions. Restart must retain each project's selected installation. The App is an optional client; closing it, signing out, losing a device or losing the relay does not cancel local work or create a periodic confirmation requirement. Apply the [autonomy](../concepts/engine-and-project.md#autonomous-operation-and-minimal-interruption) and [anchoring](../concepts/anchoring.md) principles across the complete integration.

A simple host control service keeps project/process discovery and start/monitor/control available even when an individual engine is stopped. Reuse [host registry](../cli/global-dashboard.md) and lifecycle semantics; do not add a global project engine. The service does not plan project tasks, select releases or make update decisions. It may provide installation/policy/other-process information to the engines. Its own versioning, identity and upgrade mechanism require technical design without moving project/update logic into it.

Projects are the user's primary units. The App need not expose the host service as another mandatory object or grouping. If a server containing twenty projects becomes unreachable, showing twenty unavailable projects is acceptable. Connection ownership, authorization for stopped-project controls and cooperation across installation versions are shared technical-contract work, not already settled endpoint names.

## The first installation and initialization

1. The owner starts in the App. It presents a simple shell command for the owner's VPS.
2. That command prepares the installation and simple control service and pairs the authorized connection with the App. Pairing/registration must preserve the zero-trust boundary below; billing-account association alone is not project authority.
3. Once the service is connected, the App continues the first project's onboarding through the same domain operations as `ptbk init`.
4. Initialize the project, complete selected essential access/tool setup, start its engine and make the project available in the App. Distinguish connection, initialization, authentication and verified launch; none proves the other stages succeeded.

The [attended VPS bootstrap](../cli/vps-onboarding.md) and [remote harness authentication](../cli/harness-authentication.md) remain the shared foundations. The existing standalone shell entry continues its terminal-init handoff. The App-started flow instead has a pending project-init handoff to the App; do not force the owner through a second independent initializer or duplicate intent, Wallet setup, core Books, initial tasks or workers. The [engine-first initialization](onboarding.md) describes the installer command, owner access and durable draft.

Keep initial tool setup simple. It must cover the selected harness's real native authentication, including supported ChatGPT/Codex or Claude Code account flows, rather than merely save an API key or mark an executable ready. When an attended step is straightforward to expose in protected App UI, do so; otherwise reuse the CLI/dashboard interaction through the agreed service fallback. Preserve provider consent/URL/code handling, service-user credential storage and actual readiness checks. Never send passwords, returned login codes or tokens as ordinary chat messages or switch native subscription authentication to API billing silently.

Use the ordinary dedicated/default Chrome profile and headless mode on a VPS without a display. The first App needs no browser/profile management UI or remotely controlled browser tab. Browser website authentication and native harness login remain distinct. A selected initial tool that is still awaiting authentication means incomplete setup, not a working agenda. A recognized provider quota, temporary outage or exhausted API budget is different: keep the selected configuration and finish project creation without claiming live verification. Resume eligible work automatically; prefer an available compatible configured harness over waiting for an engine-selected preference, preserve explicit MODEL constraints and do not replay work whose provider session cannot safely be transferred. A known quota deadline schedules the next attempt; ordinary temporary restrictions require no owner action or standalone notification. An exhausted budget is shown in AI tools so the owner can replenish credits. Never promote an unverified replacement over a previously verified credential. Later native tool-management screens are not a version-zero requirement.

File transfer must work during onboarding through the protected engine connection. Its formats, progress, limits and interrupted-upload recovery need a shared contract. Keep the transport extensible for later files outside onboarding; chat attachments are not required now.

## Required native controls and observed state

The first App natively offers **Start, Pause, Resume, Stop and Restart for the whole project**. These cannot exist only inside a terminal fallback. Controls call the same [lifecycle](../cli/service-lifecycle.md), including pending intent, pause reasons, selected installation, idempotency and truthful completion. A normal Restart is not an update. Force stop is an action if exposed, not another persistent state.

| App presentation | Meaning |
| --- | --- |
| Running | Work is allowed; the engine may be active or legitimately idle. |
| Pausing | The engine has blocked new task claims/continuations and is interrupting/checkpointing active task work at supported boundaries; chat remains available. |
| Paused | The process remains alive; automatic background work is suspended. Explicit chat, inspection and controls remain available. |
| Stopping | A graceful stop is still in progress. |
| Stopped | Absence/stop has been verified; the host service can explicitly start the project. |
| Health pause | The engine reports a system-caused pause; show it distinctly, with the existing composed reasons when available. |
| Unavailable | The App cannot verify current state. Do not infer a crash, stop or completed command. |

These are presentations, not seven new runtime states. The four live states and pause-reason composition remain canonical. An engine can locally be in Health pause while the App only observes unavailability. Detailed Health diagnostics, graphs, offline work and external outage notifications are not required for the first App; honest unavailability is required. A pending update appears as a [system task](../cli/system-tasks.md), not a mandatory fifth live `updating` state.

## Chats, agents and tasks

Chat is the main first-version route for assigning/changing work. Preserve separate threads with dynamic membership, actual agent/user authorship, chronological joins/messages/events, evolving titles and streaming partial replies. Supported conversations include one user with one or more agents, agent-only discussion, later user participation and one-agent reporting such as `CHAT Report`. Do not flatten this model into one anonymous assistant or require User in every chat. The UI may be simple **plain text**; Markdown, cards and rich references can come later without losing attribution or history.

Content agents solve project goals; [core agents](../agents/core-agents.md) are engine-prepared but ordinary editable/committed project Books; [system agents](../agents/system-agents.md) have engine-owned definitions. This replaces the old "non-agent" term without changing built-in semantics. Core origin does not grant hidden privileges or require another agent runtime.

[Ordinary and system tasks](../cli/system-tasks.md) use one inventory, detail and event contract. Preserve definition versus occurrence/run, priorities, conditions/dependencies, progress, completion and retry distinctions. System tasks can use engine code without a project Book or LLM call. Definition ownership, descriptive core provenance and project-relative content/system purpose are independent properties; use the shared inventory without another execution kind or separate window. Follow [task purpose](../concepts/minimal-interruption/work-purpose.md) and append-only purpose refinement for source-backed tasks. Passive agent/task summaries are useful, but the first App has no required direct source editor or full manual task/agent forms.

Later editing progresses from chat instructions to a Book source editor and then domain-specific forms. Keep that evolution possible now. A shared TypeScript Book parse/edit/serialize library, generic source CRUD and engine-reported allowed task actions are **proposals for technical assessment**, not a settled wire schema or prerequisites for version zero. Decide transport IDs/permanent IDs and rename/reference reconciliation together without replacing the [Book-name identity](../book-language/references.md) contract by assumption.

## Wallet and in-App attention

The first App provides a simple protected Wallet interface for adding/updating access credentials one at a time through the engine's existing [Wallet](../cli/wallet.md) operations. Keep credential use, encryption at rest, protected host unlock, verification and actual user-action state in the engine. Bulk import and complete parity with the terminal Wallet are not required. The platform account, project access and Wallet authorization are separate concepts; do not expose raw secrets or recovery words through general status/chat/API responses.

Required questions and notices appear **inside the App**. Preserve real authors, targeted questions, unread versus actionable state, acceptance/clearing of a particular answer and deduplication of the same unresolved need. Agent-only traffic or a reporting append is not automatically a demand for the user. One outstanding question blocks only affected work. Share the engine's [attention ownership and resolution](../cli/notifications.md#ownership-and-continuing-relevance): retire obsolete waits across clients, keep historical active User references, show each originating chat's attributed resolution reason and preserve other dependencies. An open draft/protected form remains usable when its request resolves; the App does not implement its own relevance scheduler or overwrite input. Push, email, service-worker delivery and other background notification channels are optional later work, or additions only if genuinely trivial and non-delaying. The preferred division is that the App decides notification UX from engine data/events; exact rules and delivery design remain the App team's responsibility.

The App exposes the [automatic-update switch](../cli/updates.md); displaying the loaded version is useful but optional for the first release. Advanced ranges, choosing historical releases and a separate update screen are not required.

## Access, transport and zero trust

First-version project access can be binary: an authenticated user has project access or does not. No fine-grained project roles, private-chat matrix, public agents or draft test-chat product is required. Authentication and authorization still apply to every exposed operation; simple UI is not anonymous authority.

Only the authorized client and engine may read project content. Central account/backend and relay services must not receive plaintext Books, chat/task content, files, Wallet credentials or any terminal content. The same boundary must hold for future audio/video and browser interaction. Account/registration/availability/billing metadata is separately minimized and agreed; it is not permission to send project content as telemetry. External AI providers and configured tools still receive the inputs the engine is authorized to send to them.

Share domain operations and lifecycle rather than copying terminal logic into the App or relay. The existing [local API](../cli/api.md) remains loopback-only with its current local protections. Remote access uses the platform's transport through the [App connection](connection.md): each project engine registers with a link code, keeps a signed heartbeat and a tunnel to every relay, and ends browser TLS itself behind its own passkey gateway, which serves the engine API and the signed UI bundle. Exposing the local port publicly or trusting proxy headers is not an integration. UI delivery, origin verification, client/API compatibility and the place of a framework such as Next.js require architectural assessment. Next.js is acceptable when justified by the new design, not simply because a predecessor used it.

Reconnect must preserve acknowledged commands, ordered chat/event history and partial responses without duplicate tasks, messages or external effects. Distinguish accepted, pending, applied, completed, failed and unknown outcomes. Resolve uncertain outcomes before retrying mutations. Common schemas/capabilities and conformance checks must be reviewed against this Reborn scope; the existing platform draft is a starting point and can be substantially revised before a joint contract is accepted.

## Service fallback

The preferred fallback for features without native UI is an **interactive terminal dashboard inside the web App**, preserving input, colors and interaction through the same protected access. Alternatives for the App team's assessment are engine-generated text/Markdown rendered by the App, or deferring a feature until native UI exists. Assess feasibility and the first-release scope rather than declaring one implementation already agreed. An onboarding/authentication path still needs a genuinely usable interaction; a placeholder terminal or unfinishable login is not enough.

Native project lifecycle remains required whichever fallback is selected. A service Markdown surface does not make Markdown a version-zero chat requirement. All fallback content/input obeys the same access, secrecy and encrypted-content boundaries. The separate [Computer Control](../cli/computer-control.md) capability exposes an owner-only primary-desktop viewer on the engine origin when its native host supports it. It uses the existing authenticated encrypted connection and does not make a headless VPS desktop usable or add this surface to the version-zero App UI contract.

## Explicitly deferred, designed for now

- **Early version-one candidates:** attach a project initialized independently through CLI; re-pair after loss of the original device. They share technical foundations but may differ in identity/authority checks. Existing work continues without that device. For now recovery may require SSH/physical host access. Only a genuinely trivial existing-project attachment may be added to version zero; even one extra day is grounds to defer it. QR pairing is desirable for assessment, with no fixed placement/flow required for the first release.
- Book source editing, then richer task/agent forms; diagnostics and reference warnings supplied by the engine.
- File attachments outside onboarding, richer chat rendering/cards/references, detailed Usage/Health and graphs.
- Remote full-duplex live audio processed by the engine, later video, and general remote watching and control of agent tabs. The platform reserves `live-audio@1`, `live-video@1` and `browser-tab@1` as WebSockets on the engine origin; engines must not advertise them yet. Design the connection for these later capabilities without implementing them all now. The independent [local terminal voice mode](../cli/voice-chats.md) does not make remote App/relay audio a version-zero requirement.
- Fine-grained project permissions, advanced/background notifications and offline work.

Extensibility is required now; the complete future feature set is not.

## Technical handoff and joint acceptance

The paired engine implements `ai-tools@1` independently from initialization. The project's real enabled harness inventory supplies `items` and their ordering; an installed binary or an OS account alone does not select a tool for the project. Disabled and unconfigured adapters appear only in the optional `availableItems` catalog with neutral status and no problem, and never trigger an automatic verification or a login request. Only an explicit, successful verified sign-in adds or re-enables a hosted catalog record. A check calls the selected real provider (or the configured local model route), never an unselected hosted adapter. Credential-free connections do not offer cloud sign-in. A new account or API key is verified before the shared tool operations change `ptbk.json` or its ignored credential store. Account repair uses a fresh project profile; sign-out never deletes the OS user's shared login. The initiating gateway session owns each transient sign-in. Permission or session revocation prevents a late credential promotion. Authentication-blocked chat replies expose `recheck.aiToolId` and wait for verified credentials without periodic paid retries.

`updates@1` exposes the actual armed UI check deadline, the engine update lookup time, and Check now. Check now uses the scheduled verification policy, coalesces concurrent checks, enforces a per-engine one-minute request interval, and refuses under manual policy. It cannot approve a delayed release. Completed checks emit `updates.changed`; tool transitions emit `ai-tool.changed` only to members who still hold the read permission.

The independent `engine-update-manual@1` capability enables **Update now** for a confirmed engine release in manual mode. The typed route requires settings management permission and fresh passkey step-up, approves only that version, and uses the existing maintenance scheduler (active work finishes, new work waits). It does not change automatic-update policy or show host commands.

The TLS origin checks public certificate logs hourly. It compares DER SubjectPublicKeyInfo hashes, not issuer names, serials or certificate fingerprints, against keys the engine retained before issuance. Its own key history survives renewal and restart. Bounded or failed log lookups are reported as failed checks, never a clean result. Findings appear in the existing Security panel and local engine log. Email and push delivery depend on the App notification transport. `PTBK_CT_WATCH=off` explicitly disables the lookup; the conformance development CA does not query public logs.

The engine owner defines Reborn behavior. The App/integration team proposes a

## Engine-owned desktop extension

Computer Control is now an engine capability, independent of the App UI bundle and Desktop Console. The owner-only `/computer` surface and `/api/v1/computer/*` routes display and operate the existing primary desktop of the engine host over the authenticated gateway. Screenshots are polled PNG frames, not the deferred `live-video@1` WebSocket capability; do not advertise that capability on this basis. Project members without the owner role cannot observe or operate the host. Tool defaults, permission readiness, human takeover, emergency stop and local-only media policy are defined in [Computer Control](../cli/computer-control.md). Control of a different machine remains deferred.

## Book editor language

`GET /engine` may include `bookLanguage` for the paired App editor. Generate its keywords, MODEL aliases and fields, harness variants and thinking levels from the exact language tables compiled into the running engine. This is data for drafting and highlighting, not a way to send executable code or enumerate installed tools. It does not imply `book-editor@1` or grant permission to edit agents. Older clients may ignore it, and older engines need not send it.

An initialized engine advertises `book-editor@1` when it can validate and save a project agent Book and serve its recent editor revisions. Reads need `agents.read`, and validation and saves need `agents.write`. The current source and its revision describe the same file content. A save is refused if the source changed after it was opened, has an error diagnostic, or belongs to the engine. A content edit keeps the identity of the selected agent and does not rename its Book. The existing project writer serializes edits, observes active work ownership, and publishes only the Book being saved.

The revisions API includes the current source, the prior baseline, and recent App saves. Those snapshots are bounded and kept in the engine's private App state, never in the dashboard or relay. The project's Git history remains the full publication record. A direct edit of the Book changes its current revision and cannot be overwritten by an older App draft.

## Commercial authority, 13 November 2026

Follow [website licensing](licensing.md). Website handles billing and capability grants; App coverage is advisory. Never stop or gate the engine for an absent/expired/over-capacity license, or sync failure. Existing security/ownership rules and manual pause remain unchanged. Website/App account handoff is distinct from engine pairing.

## Manual sign-in from the paired app

An engine with an enabled project browser advertises `wallet-sign-in@1`. The owner selects **Sign in manually** on a saved login or pending request, including a request for a second factor. The engine binds the selected site, account, request step and browser profile to a private tab. The signed app receives the live view over its engine origin through the existing TLS relay. The owner can use a phone on another network. An SSH console links to the same Wallet item.

The live channel accepts one controller with the opening gateway session and the required permissions. The opening operation requires fresh passkey verification. Bound the capture, input, attachment window, idle time and total lifetime with the App live-session contract. Show only the selected origin and approved identity-provider origins. Additional enterprise identity providers can be listed as exact HTTPS origins, separated by commas, in the engine environment variable `PTBK_WALLET_IDP_ORIGINS`. Follow a popup only when Chrome attributes it to the selected sign-in tab. Keep frames and input outside agent traces. A changed step, different account, unrelated tab or uncompleted sign-in keeps the request pending. Closing the session abandons the attempt. Explicit hand-back after verifying the requested service and account allows the waiting work to continue.

The tab capability itself covers only the browser tab and its approved identity-provider popup. Codes and approvals on another device still require the authenticator available to that service.

## Explicit desktop takeover during Wallet sign-in

`wallet-desktop@1` is independently negotiated and is not the generic `/computer` page. After an explicit primary-desktop warning and passkey step-up, the same engine-origin gateway session may start an exclusive desktop lease from its attached `wallet-sign-in@1` browser session. The lease retains the exact Wallet record or still-pending request step and the original protected browser profile. The App remains in the tab viewer route, including on mobile. Do not refocus a window or dismiss a dialog when starting the lease.

The existing relay transports browser-to-engine TLS. The scoped endpoints return only private no-store frames to the owning session and accept only bounded native click, wheel, key and text requests tied to a recent desktop frame and foreground window. There is no clipboard or accessibility-tree transfer, agent tool output, recording or trace for this lease. An exclusive host marker fences native agent operations and other desktop viewers, protects the exact browser reservation and prevents new raw browser grants while active. Other protected browser or Wallet work blocks native takeover. No pause/stop latch is created or cleared by the Wallet lease.

The browser channel and its protections stay in place while desktop mode suspends tab frames and input. Explicit return, loss of the channel or owner authority, change to the Wallet target, or the lease limit revoke desktop authorization first. A lease is at most two minutes with a 45-second viewer idle limit and cannot outlive the parent browser session. Ending desktop mode returns to the same tab, leaves the request pending and never releases it to the agent. Only the subsequent explicit, verified tab hand-back may resolve a request.

Native availability is checked independently of protocol support. A headless browser, Linux/VPS engine, unconfigured or disabled Computer Control, a locked host, missing native permissions or a conflicting desktop session may leave only tab control available. The [native platform limitations](../cli/computer-control.md) still apply to actual dialogs, including protected OS surfaces and hardware authenticators. On an interactive supported host, validate a real system WebAuthn dialog with a disposable test site and account from both a desktop browser and a phone. Confirm that the dialog appeared, physical host input still takes priority, and leaving desktop mode did not resolve the Wallet request.

## Named harness management after initialization

The independently negotiated `ai-tool-management@1` capability exposes the project's ordered named HARNESS records and a separate supported adapter catalog. Onboarding is unchanged. The owner can add a distinct connection (install supported missing software, save disabled, then verify sign-in), rename, enable, disable, remove and reorder it. Reuse the shared tool operations and credential promotion; no new general configuration editor or browser/runtime controls. Instance-addressed checks and credential flows retain precise attribution; the original `ai-tools@1` provider aliases remain available. Mutations require owner permission, step-up and the observed revision, with the shared independent last-of-type and in-use acknowledgements.
