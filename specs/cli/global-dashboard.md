# Projects on This Computer (host console and registry)

[Main specification](../_main.md) · [Project dashboard](terminal.md) · [Project locking](locking.md) · [Emergency stop](panic.md)

`ptbk console --global` (legacy alias: `ptbk dashboard --global`) is a continuously refreshed overview of known projects and their engines on the local operating system. It works from any CWD, including outside Git and outside a Promptbook project, without selecting or initializing that directory. Diagnose conflicting project selectors such as `--path` rather than silently narrowing global scope.

There is no global engine. Each engine owns one project agenda or a [pending initialization](../app/onboarding.md) until setup completes. The global dashboard is an independent discovery/navigation/control client, not another scheduler. Its terminal tab title follows [terminal-title](terminal-title.md): `ptbk <animated default agent visual> Global`.

The target [App integration](../app/integration.md) may use a simple host control service over this registry for process launch/monitoring and stopped-project controls. It does not schedule project tasks or decide updates; individual engines own [self-update](updates.md), including shared-installation policy checks. Different project installations/loaded versions remain supported. Remote identity/access and version interoperability need a joint contract; the host service need not become another user-facing grouping in the App.

## Durable registry and live discovery

Maintain a host-local registry outside individual projects under the shared [home/identity policy](workspace.md#home-directory-and-shared-projects-root). Sudo preserves the original user's project/discovery scope; direct root uses root's own scope. Successful initialization/start registers the project; live discovery also includes engines launched by other clients, foreground/background modes, global/project-local installations and supported package versions. Do not limit discovery to this client's history or installation, and do not scan unrelated directories to invent projects.

The terminal and native desktop Console share one registry per OS user. Resolve the profile/home from the OS account, not the shell's `HOME`, `USERPROFILE`, `LOCALAPPDATA` or `XDG_DATA_HOME`. Under that profile, Windows keeps `AppData/Local/Promptbook/`, macOS keeps `Library/Application Support/Promptbook/`, and Linux keeps `.local/share/promptbook/`. Each contains `projects/` (durable) and `services/` (live). Drafts stay under the account's shared projects root. An explicitly set `PTBK_HOME` can still isolate test or development registries. Alternate old registries are not merged or deleted. Starting an existing project with a current engine registers it again without moving its files.

The global console also reads this user's saved [engine-first initializations](../app/onboarding.md). From the instant `ptbk init --prepare-only` reserves an engine ID, show one `initializing` row for that project, including before pairing, passkey creation, naming and folder selection. The row shows its ID, current setup step and title when available. Enter resumes that initialization. A stopped setup service or an installer retry keeps the row. The same row becomes the regular project once its published folder is registered; completion receipts alone do not bring back forgotten projects. Agenda lifecycle actions apply after setup. Observing an initialization never starts its service or registers its private staging directory as a project.

A known project remains registered after graceful stop, force stop, [panic](panic.md), process exit and OS reboot. Enabled persistence restores all such services at OS startup: inactive agendas become live paused rows, while only prior running/Health-only ones may work after checks. Opted-out/failed launches remain honest stopped/unavailable rows. Reconcile transient process records without deleting its durable entry. Equivalent paths/installations identify one project; successive engine instances remain distinct. Explicit registry removal is how the operator forgets it.

Private metadata identifies the canonical project path, selected installation and enough non-secret launch context to use ordinary start again. Live records include verified owner identity, actual loaded version/mode and local control discovery. Label last-run data historical when no owner exists; never show an old PID, endpoint or version as live. The registry is not a task store, credential catalogue or global execution queue. Preserve project configuration, recovery evidence and [startup intent](persistence.md).

Respect OS-user permissions and authentication; state inaccessible coverage honestly. Registration grants no cross-user authority and exposes no tokens or unauthorized content. Local discovery/control works offline and without HTTP or an internet relay. The common discovery/control contract remains interoperable across supported engine versions.

Verify process identity before presenting live state or controlling an owner. Distinguish verified `stopped` from unknown/unreachable and from the four live states. Stale records, PID reuse or connection loss cannot authorize control of an unrelated process. Registry reconciliation/removal never substitutes for [project lock cleanup](locking.md).

## Table and navigation

Project [sounds/desktop notifications](notifications.md) do not extend to this host-wide view in the current specification. Monitoring all projects, global preferences and effects-owner transfer on entering/returning from nested project views are explicitly deferred. Preserve the existing global dashboard behavior rather than infer a host-wide notification coordinator from the project-client rules.

Show a bounded keyboard-navigable table of known projects, including stopped ones: name/unambiguous path, verified current state, actual live version/process/mode, freshness and concise work/wait summary when available. Stopped entries explicitly say `stopped`, without a live PID or ready endpoint; last-run information remains inspectable. Stopped is observed absence, not a fifth live state. Pending restart is labelled intent.

For a paired project, show its registered App address, including its engine ID, in the table and in raw output. O opens that address for the selected project. An initializing row gains the address after registration, and a stopped row can show the saved address without reporting it as reachable.

Identify projects whose live engines currently hold [keep-awake protection](power-management.md#system-controls-and-status). The global view reports verified requests from accessible engines. It does not acquire or release requests itself.

New registrations appear, state changes propagate and ended engines become stopped rows rather than disappearing. Preserve project selection/focus across exits, starts and resize. Narrow terminals/long paths remain usable. `--raw` continuously emits plain state/events with no hidden prompts or cursor art.

With no known projects, show an empty state and keep monitoring. With known projects but zero active engines, keep stopped rows and truthful counts. Distinguish both from failed or permission-limited discovery.

Clicking a live row or pressing Enter attaches to its [project dashboard](terminal.md) without `cd`, lifecycle changes or lock acquisition; returning leaves it untouched. Clicking a stopped row selects it and offers explicit Start through the shared launcher, not implicit startup from inspection/selection. The wheel moves selection and visible shortcut labels support the same actions and confirmations as the keyboard. Diagnose missing paths/installations and incompatible/unreachable owners rather than substituting another target. Q/Ctrl+C closes only the viewer.

## New project through the shared initializer

Provide a discoverable **New project** action and keyboard shortcut, including in the empty state. Invoke the exact same [initializer](initialization.md#draft-confirmation-and-project-creation) as ptbk init under [DRY](../coding-standards/shared-logic.md), not another wizard or initialization implementation. Keep its location step visible but limit this entry to a new child in the shared projects home; explain that another location requires ptbk init. All other intent, harness/default/test, naming, Wallet, progress/back navigation and final create-and-start behavior is shared. Cancellation before confirmation leaves no new project/directory/registry entry. Successful creation registers and starts normally; preserve sensible navigation back to the global view.

Registration/discovery must reliably expose a newly initialized/running project even if its actual project directory differs from the launching CWD. Include fresh Ubuntu/DigitalOcean initialization as an acceptance scenario: a usable project dashboard cannot coexist with an unexplained absent global entry under ordinary supported use. Verify registration/discovery using the actual initialized path; do not present an unverified root-cause explanation as a requirement or confirmed diagnosis.

## Individual and bulk controls

Provide discoverable individual controls, including Start paused, and bulk actions over all applicable known projects. Invoke shared project/domain operations, not duplicated UI lifecycle/persistence logic.

| Bulk action | Shared behavior |
| --- | --- |
| Start all | Start verified stopped projects using recorded project/installation context; leave live engines unchanged. Start is not Resume. |
| Start all paused | Start verified stopped services directly paused before claims; leave live owners unchanged. |
| Stop all | Gracefully stop applicable live engines, including paused ones; distinguish draining from completion. |
| Force stop all | Immediately stop applicable live engines and all their owned execution processes, as with `ptbk panic`. |
| Pause all | Add manual pause to applicable live engines and drain active background work. Preserve Health reasons and conflicting-intent confirmation rules. |
| Resume all | Remove/cancel applicable manual pause intent; independent Health reasons may still block scheduling. Never start stopped projects. |
| Remove all stopped | Forget only verified stopped entries under the removal contract below. |

Apply shared idempotency, verification and stale-intent rules per target. Pause/Resume/Stop do not start a stopped project. Start does not replace a live owner. Bulk actions keep the global overview open rather than opening a viewer for every project.

Show per-project accepted/pending/completed/failed/unconfirmed outcomes and an overall summary. Continue independent targets after another fails, without claiming complete success. Revalidate ownership/state when applying actions; never blindly replay against a replacement. `ptbk panic` is the directory-independent emergency force-stop shortcut with its own confirmation contract. No global execution queue/engine is introduced.

## Removing projects from the registry

Removal forgets only the host-level entry and associated startup/launch/discovery registration, so reboot does not restore it. Preserve the directory, Git history, configuration, Books, browser sessions and recovery/evidence files. Inspection or removal never authorizes project-data deletion.

Only a verified stopped project may be removed. Running, pausing, paused and stopping engines must first complete ordinary or forced stop; unknown/unreachable is not proof of eligibility. Explain the required stop rather than silently performing it during removal.

Provide individual removal and bulk Remove all stopped. In a mixed list, bulk removal leaves live/uncertain entries present. Recheck eligibility immediately before removal, including concurrent starts; never erase a live registration. A later explicit init/start registers the preserved project again.

## Acceptance outcomes

Open outside Git with no projects: the view stays open. Initialize/start projects through different installations, versions and modes, including no-HTTP/offline use; each accessible project appears once. Stop/force-stop and reboot: enabled startup restores an inspectable paused service without tasks; failed/opted-out launches stay truthful stopped rows. Distinguish unknown owners, stale records, PID reuse and permission-limited coverage.

Individually and in bulk start, pause, resume, stop and force stop mixed live/paused/stopped projects. Verify pause composition, no duplicate owners, no implicit starts/resumes, stable selection, partial failures and no viewer fan-out. Attach/return/close without lifecycle effects.

Remove one stopped entry and all stopped entries from a mixed list. Live/uncertain entries cannot be removed, including during concurrent start. Project files/history/sessions/recovery survive; explicit start registers it again. Exercise missing paths/installations, long paths/resize/raw and zero-active versus zero-known counts. Observation/removal never deletes project locks.
