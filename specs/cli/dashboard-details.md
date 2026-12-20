# Dashboard pages and detailed views

[Main specification](../_main.md) · [Home-screen layout](dashboard-layout.md) · [Shared controls](controls.md) · [Shared status](status-view.md)

The project dashboard is an operational home screen plus **pages**. The home screen contains compact tiles. Enter or a documented shortcut opens a domain page that takes over the dashboard surface. Do not implement detailed views as an in-place expansion that leaves the full tile grid visible around it.

Pages may contain scrollable lists/logs/details. Preserve a concise fixed page identity/context and discoverable actions where practical, while the body scrolls. Escape returns to the previous dashboard level; viewer-local focus, scroll and drafts survive refresh and resize. Opening/closing a page is inspection, not mutation.

All page actions call the same engine/domain operations as CLI/API. A page is a UI/controller for its domain, never the place where scheduling, health monitoring, tool recovery or persistence business logic is implemented.

## Harnesses page

**Harnesses replaces the home Current work tile/log and its Execution page.** List all open harness sessions, including idle ones, with responsible agent, task/occurrence/chat links, actual state/freshness and available statistics. Access retained ended-session evidence separately without presenting it as live. Selecting a row opens the common detail for that same session, independent of native attachment support. Preserve selection through refresh/resize/return; several sessions for one task remain distinct.

Show actual named tool, harness/version, nonsecret account/billing context, model/thinking level, phase/wait, attempts/turns, output/usage, control mode and outstanding Saved/Delivered/Applied task-change receipts. Unknown, unreported and unsupported values are explicit. Native provider terminology and actual context take precedence over defaults; no misleading single provider label for the whole project. The home tile contains a compact session summary; technical internals live here.

Native entry follows [session control](harness-sessions.md#deliberate-entry-and-control-modes): Do not enter (default), Watch only, Control; then exclusive/shared selection, with another shared-control warning. No automatic mutation merely from opening detail. Native attachment uses the original client on the same live session; unavailable capability leaves the common view usable. The terminal hands off the whole screen and returns to this same selected detail after safe detach, exit or failure, restoring terminal state. Use the adapter's verified return method rather than treating Escape or `/exit` as universally safe.

There are no new separate Pause/Stop lifecycle buttons per agent, task or session. Contextual task instructions remain available through chat; whole-engine controls remain on System. Exclusive ownership gates only the selected session's automatic inputs, not other work or the global lifecycle.

## Tools page and management

Show the ordered [tool inventory](tools.md), identifying each instance by name, type and variant, with enabled, usable, currently used and retained-current-use/draining states distinguished. The home Tools tile shows only a compact health/count/problem summary.

The Tools landing uses the shared nested tile hierarchy for types/resources, then exposes the ordered inventory and selected-instance detail. Its management view provides add, modify, reorder, **enable and disable as primary actions**, and clearly secondary permanent removal. Opening one tool may enter a nested tool detail page while preserving the Tools list selection.

Editing exposes the variant's applicable fields, optional description and safe credential-reference input. Explain actual account/profile identity; do not imply that two names referencing one native login or browser profile are two separate accounts. Secret values are write-only inputs and never shown in ordinary detail responses.

All actions call the same [management operations](tool-management.md) as CLI and init. Configuration changes commit immediately; they are not generic temporary dashboard controls. Display applied, committed, pending-persistence, refused and failed outcomes honestly. A live refresh or opening a form never performs a save. Protect stale edit revisions and preserve another client's accepted changes.

For an in-use modify/disable/remove, offer the shared alternatives: save the change while current work finishes with its acquired context, or invoke the existing **whole-engine force stop** and then separately apply/reconfirm the tool change after termination. Do not invent a tool-specific force-stop operation. Removing/disabling the last enabled browser/harness, including harness loss through a runtime dependency, requires the additional specific confirmation about the actual affected work. With a usable harness, a missing browser does not prevent unrelated task claims. An optional unused runtime is not another baseline resource requirement.

## Local models page

Within Tools, present **Local models** as a distinct category with **Add local models** available before any runtime exists. Use the same [setup and management](local-models-setup.md) as init/CLI: discover hardware and existing resources, recommend/download/test a suitable combination, then save independent local connections without changing subscription logins or agent Books. Technical harness/runtime choice stays in advanced details. Show real progress, cancellation/retry and per-connection outcomes; a ready hosted route does not turn a failed local setup green.

Runtime detail shows installed/available models, known sizes, loaded/busy/capacity state, actual endpoint/locality, dependent harness connections and shared consumers. Offer supported download/load/unload/removal, service diagnostics and maintenance actions through engine operations. Clearly separate disabling/removing this project's reference from stopping/updating/uninstalling a host service or deleting shared model weights. Revalidate their broader impact and refuse/defer unsafe maintenance. Viewing/refreshing the page neither runs inference nor installs anything. Show actual local/runtime/model attribution in Harnesses/session detail as well.

## Individual browser page

For the selected named browser tool, show saved and effective variant, profile source, authorized resolved path, `isHeadless`, actual launch/connection health, ownership/busy state and retained active uses. Distinguish newly saved settings from an old context still used by current work. A profile path does not grant access to its contents, cookies or credentials.

Show real redacted failure evidence, automatic recovery attempts/outcomes and next retry where known. Recheck, retry startup, restart, kill and open-test-GitHub-tab actions target its **actual profile connection pool**, calling the same [browser recovery](browser.md) as automatic repair. Label deferred safe-boundary actions; preserve sessions, task checkpoints and external-effect evidence, and never kill unrelated browsers or restart the entire engine as ordinary browser repair. Show connected engines/active tabs and that restart/kill affects all users of this selected pool. There is no master/slave engine; the last managed disconnection closes the process. On supported local clients, show [live control](browser-tab-control.md) for a selected tab, who controls it and whether it is awaiting handoff.

Only a concrete required human decision/input/action sets Tools/Browser attention. Significant failures and automatic recovery stay inspectable here without attention merely because they occurred.

## Wallet page

Wallet has its own home tile and page over the project [sub-engine](wallet.md). Summarize readiness/pending count compactly; list service/account labels and pending actions in detail. Provide protected credential management with visible-by-default username, masked-by-default password with typing feedback, independent reveal and deliberate recovery/setup input through shared operations. Offer the distinct English actions **Mark as seen** (remove this alert, keep waiting) and **Reject request** (deny/end this request and its alert); opening the page alone does neither. Saved input is not verified login success; preserve the continuing request through further factors and verification. Never show passwords, recovery words or raw keys in ordinary detail/status, logs or snapshots. Use the one attention presentation, clear answered actions promptly and keep independent work running.

On supported local clients, keep **Sign in manually**, the protected [password save choice](wallet.md#remembering-a-password-from-manual-sign-in) and the explicit tab handoff in the relevant Wallet controls. Show authentication and tab ownership as separate states.

## Agents, Chats, Tasks and activity pages

Agents, Chats and Tasks remain separate home tiles and separate pages.

The Agents page lists every available agent with actual activity and assigned queue. It can open the selected agent's source, current/queued work and direct chat. [Book editing](book-editor.md) defines the shared editor; do not create another source editor here.

The Chats page lists all conversations, unread/actionable states and new Chatter-first entry. Opening a thread enters the ordinary full chat view with live task cards, declared multi-agent authorship, input during progress and post-final Thinking/duration collapse under [chat UI](chat-ui.md). A new explicit User ping marks attention without forcing navigation; actually displaying its message during active chat viewing marks it seen project-wide. The unanswered waiting state remains inspectable without retaining that occurrence's attention. Use the shared project effects control even while chat/detail/Wallet is open under [notifications](notifications.md).

The Tasks page uses the [complete task view](task-views.md), with smart default order and user-selected sorting independent of engine scheduling. Tasker remains the task-authoring entry.

Remove the standalone Results/Activity tile, page and attention source. Keep the general operational event/error/recovery log on System and each task's outcomes, errors and execution evidence in its own detail. Historic failure or completion alone does not request attention. External activity log remains the external-effect audit and History remains Git history.

## Usage page

The [Usage](usage.md) page defaults to a simple seven-day summary and supports grouping/filtering with self-only/inclusive scope. It may remember the last view locally. Show agents in agent views, harnesses in harness views and only relevant labels in aggregate views. Billing mode and exact/estimated/unknown coverage remain visible; price-list version/timestamp details stay hidden. All totals are reproducible from durable raw records and independent historical prices, with no double counting.

## Synchronization page, only when enabled

Render a dedicated Synchronization tile/page **only while effective Git autosync is enabled**. Its page shows redacted Git origin/tracking branch, observed phase, last attempt and successful integration/publication, known pending incoming/outgoing work, errors/conflicts, deferred integration and next retry. Unknown or stale information is explicit.

Provide **Synchronize now**, invoking one cycle of the shared [synchronization coordinator](git-synchronization.md), with accepted/queued/running/success/deferred/failure outcomes. Coalesce overlapping requests with scheduled/boundary attempts. It does not create another scheduler or bypass dirty-work safety.

When autosync is off, omit this dedicated tile/page rather than showing a permanently inactive box. General configuration inspection can still report the stored choice.

## App page

The App page replaces the former Connection page and presents the project's [App connection](../app/connection.md): Not linked, Linked, Connecting, Refused or Problem with the next step; the engine ID, fingerprint code and App address; each relay's state, last problem and next retry; the last heartbeat and any clock skew; and whether opening the project from the App works yet. The tile stays compact, and long addresses must not force the home screen to scroll. An unlinked project is neutral; only an actionable problem raises attention. The local dashboard address is not presented here or anywhere else.

## System page

The System page owns the Promptbook Engine's operational identity and lifecycle: project/runtime location, actual engine version/installation/process data, lifecycle/pending intent, manual Pause/Resume, stop/restart/force actions and the **complete set of active pause reasons**.

Expose the shared [update policy](updates.md) and its automatic on/off operation here; pending/running update progress appears as a system task in the ordinary task views. The terminal and App do not maintain separate update schedulers or infer a fifth `updating` lifecycle state. Range inspection/editing uses the same saved policy when supported; the first remote App only needs the switch.

The Power section exposes the shared [Keep awake controls and status](power-management.md#system-controls-and-status). Show the engine host's power source, saved mode, effective protection and last work time. The terminal and local desktop app invoke the same engine operations.

When only the ordinary manual pause reason exists, keep the presentation simple. When health or multiple reasons coexist, show each reason with its owner/severity and explain why generic Resume may not return the engine to running. System invokes shared lifecycle operations; it never edits Health's measurements to fake recovery.

## Health page

The Health landing uses compact metric/incident/remediation tiles and drills into relevant measurements and controls, rather than expanding everything at once. The Health page is a controller/view over the exactly-one-per-engine [Health sub-engine](health-sub-engine.md). Show disk, RAM, swap, combined available memory, CPU/load, connectivity, configured preventive limits, incident freshness/severity and scheduling impact.

Expose Promptbook-project cache cleanup and supported Linux swap remediation through Health sub-engine operations. Allow incident-scoped override only for a soft health pause and show a strong warning. Hard health pauses have no override.

Do **not** put generic manual Pause/Resume or a "Pause all" control on Health. Manual pause belongs to System. Merely viewing/acknowledging the tile/page does not resolve a health incident.

## External activity log, History, Files and report

Provide distinct compact tiles/full pages, independently of autosync: [External activity log](action-log-ui.md) reads external Markdown mutations/outcomes and verified task/evidence links; [History](history.md) reads Git messages and available branch/merge topology, with recognized agent formatting and verified links, plus current changes and current-branch/upstream scope in Electron; [Files](files.md) offers confined project browsing, including the narrow hidden-agent-directory exception, formatted Markdown/JSON/Book and supported images. Electron additionally supports text editing and bulk operations through the engine. Video playback is deferred. These complement the operational log on System and per-task outcomes; they are not names for one log. Shared readers preserve selection/scroll and never create audits, reports, commits or provider calls. Book viewing/editing shares its long-document core.

The full-width [brief](project-report-ui.md) above the home grid reads only the last complete Chatter message. Discuss creates a new seeded chat; Refresh explicitly requests shared generation. Earlier briefs remain inspectable in `report.book` through Files.

The Wallet page additionally offers [Import credentials](wallet-import.md), initially Bitwarden, with protected individual/all/none selection and duplicate/conflict handling. [Generate new 12 words / Reset Wallet](wallet-recovery.md) uses actual decryption availability: preserve/re-encrypt all records when a key remains; otherwise require strong all-data-loss warning and separate destructive confirmation before an empty reset. Keep encrypted account metadata and provide these owner operations without manual file deletion.

## Acceptance outcomes

Open every applicable page by keyboard and return without mutation. The root grid is not rendered as background clutter while a page is open. Long inventories and logs scroll while context/actions remain usable. Verify actual execution metadata with multiple instances/consultations and unknown model data. Add/enable a tool from another terminal during active work and observe immediate availability. Test browser recovery without secret disclosure or unrelated kills. Toggle autosync: its tile/page appears only when enabled. System and Health pages remain distinct.

System's scrollable operational log retains runtime events, last/current errors and automatic-repair progress formerly shown in Results. Task details retain their own results/errors even when supporting work is muted. General progress, unread outcomes and resolved historical incidents do not request attention; only actual remaining human dependencies use the shared mechanism.
