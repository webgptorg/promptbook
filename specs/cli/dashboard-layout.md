# Dashboard home screen and pages

[Main specification](../_main.md) · [Shared status view](status-view.md) · [Dashboard pages](dashboard-details.md)

Terminal and browser project dashboards are a coherent **operational cockpit**. The root is the **dashboard home screen**: a bounded set of compact labelled tiles that summarizes the engine and routes the operator into full dashboard pages. It is not a long status document and it must not require ordinary scrolling.

The [global dashboard](global-dashboard.md) remains a separate host-wide table, not another project home screen or another engine.

## Home screen contract

The home screen must fit completely inside a normally usable terminal/window. A standard terminal, a moderately narrowed VS Code terminal and a fullscreen terminal must all present the complete home screen without vertical scrolling. Extremely tiny terminals may fall back to a minimal/limited message, but ordinary use must not require the operator to scroll past tiles to discover state or actions.

Use the available width and height responsively:

- wider surfaces may place several tiles side by side and use additional whitespace or slightly richer summaries;
- narrower surfaces reduce columns, shorten secondary copy and stack compact tiles;
- shorter surfaces reduce nonessential lines before dropping an important tile;
- larger surfaces may expand spacing and bounded previews, but must not turn the home screen into a verbose diagnostic dump.

The renderer reacts to terminal resize and repaints the layout without losing selection, drafts or page state. Responsive behavior applies to **height as well as width**. The home screen should utilize the available surface, not assume one fixed terminal geometry.

Render a clearly recognizable **shared application header above the entire tile grid**, identifying **Promptbook / ptbk** and the project name. Use a full-width prominent identity panel, immediately followed by the [last saved Chatter brief](project-report-ui.md) from root `report.book`; compact responsively without hiding the project or meaningful report content. Actual lifecycle/pause state remains in the relevant tiles, especially System, and its page; do not add another paused/pausing badge to this identity header. It visually unifies the home screen so the tiles read as domains of one application, not unrelated boxes. The header is separate from the tiles, not another focusable tile, and must remain prominent without becoming tall or verbose. Version, installation scope, process/path/location, connection URLs, detailed execution/provider data and other technical metadata belong on the appropriate dashboard page rather than permanently consuming home-screen space.

Reserve identity plus the concise brief in responsive height/width calculations; shorten secondary content before sacrificing identity or forcing normal-size scrolling. The terminal window/tab title does not replace this in-application header.

The home screen contains compact tiles for operational domains. A tile shows only the smallest useful summary: healthy/idle/busy counts, current work, actionable problem summary or another bounded state. It is a navigation/control surface, not the complete content of that domain. The detailed inventory, diagnostics, lists and long explanations live on the corresponding page.

At minimum preserve the existing domains as compact tiles/pages: **Harnesses**, **System**, **Health**, Tools, **Wallet**, Agents, Chats, Tasks, **Usage**, **External activity log**, **History**, **Files**, App, and Synchronization only when autosync is enabled. System owns engine/lifecycle/manual-pause controls and pause-reason inspection; Health is the UI for the per-engine [Health sub-engine](health-sub-engine.md). The exact grid and ordering may adapt to the available geometry, but operator attention and current service state remain prominent.

## Focus and attention are independent

The home screen has a **focus** used for navigation. Arrow keys move focus between tiles and the focused terminal tile uses a **double-line border and bold heading**, clearly visible without color. Reserve border/content geometry so focus changes neither resize the tile nor shift its content/neighbors. Browser focus is equivalently prominent and distinguishable from attention. Focus is solely the operator's cursor. It must never be stolen merely because a different tile becomes important.

There is **one shared attention mechanism**, regardless of whether a task question, Wallet login, tool problem or another domain caused it. Apply the engine's [minimal-interruption principle](../concepts/engine-and-project.md#autonomous-operation-and-minimal-interruption): attention is exceptional and resolved automatically when possible, without a global work stop.

Separately, a tile has **attention only when its domain requires a concrete human decision, input or action**. Mere warning/failure, an important completed result, unread history or an ongoing autonomous repair does not qualify. Keep their status/diagnostics inspectable without requesting attention. Multiple actual human dependencies may mark several tiles. Attention does not move focus, open a page, block another action or force resolution order; the operator retains control.

New/unseen attention should be visually conspicuous, for example by a restrained blink/pulse in addition to its warning tone. The animation exists to make it difficult to overlook a new issue, not to punish intentional ignoring. Do **not** expire the conspicuous state simply because wall-clock time passed: an unattended dashboard may sit open for hours before an operator looks at it.

Apply the [shared seen-versus-resolved contract](notifications.md#seen-is-separate-from-resolved). Actually displaying the relevant message during active chat viewing clears that occurrence's attention across all clients, including its related task presentation, while the unanswered question/wait remains inspectable. Opening a list or navigating elsewhere is not reading the message. Wallet requires explicit **Mark as seen** or **Reject request**; merely entering its page does neither. Health/system incidents remain visibly marked until actual resolution or a supported explicit incident override. Do not blanket-dismiss all domains based on general activity.

A saved user response clears its question's attention immediately, before agent/model processing or a Git batch, and updates every surface. Shared durable seen state can remove a chat/Wallet alert without answering or unblocking it. Several pending items retain individual seen and resolution state behind the same presentation. Focus and attention remain distinguishable when both apply to the same tile.

Reduced-motion mode removes blinking/motion but retains equally clear unseen-versus-active warning semantics without relying on animation or color alone.

## Pages, not expanded panels

Clicking any part of a visible tile or pressing Enter on the focused tile opens that domain as a **dashboard page**. The clickable area follows the actual terminal layout, including the compact list after narrowing or resizing. Do not keep rendering the whole home-screen grid behind or around an enlarged "subpanel". The page replaces the home screen as the primary content of the dashboard until the operator returns.

Escape returns one level to the previous dashboard page/home screen. Escape at the home screen exits only that dashboard viewer, never the engine. Direct letter shortcuts may jump to the same pages/actions, but must not create alternate business logic.

A dashboard page may use the full terminal/window and may scroll when its content is larger than the viewport. Prefer a stable page frame: keep a concise page title/context and discoverable controls/footer fixed where practical, while the list/log/detail body scrolls. Lists such as tasks, chats, agents and activity preserve selection and scroll across live updates and resize. Editing/composer controls retain drafts and local navigation.

On terminals that report mouse input, visible list rows and underlined shortcuts use the same actions as the keyboard, including Back and confirmations. The wheel scrolls or moves the selection without opening a row. A press on a different row or tile from the release is not a click. Terminals without mouse reporting remain keyboard-operable. To keep native selection without the terminal's selection modifier, set `PTBK_TERMINAL_POINTER=off`.

Opening a page is inspection/navigation, not a lifecycle/task mutation. The narrowly defined chat-message seen acknowledgement uses the shared operation only on actual active display; opening other pages alone never resolves their requests/incidents. Actions on a page use shared engine/domain operations. Returning to the home screen preserves the operator's tile focus and reasonable local page state.

## Nested tile navigation

Apply the same tile-to-page hierarchy below the root. **Tools** and **Health** landings use compact tiles for their categories/resources, leading to relevant inventories, measurements, incidents and controls; do not make the first click dump all detail at once. Continue to selected tool/browser, incident or other leaf detail as needed. Inventories may use lists at the appropriate level. Enter opens the focused child; Escape/Back returns one level with selection preserved.

A dedicated [Usage](usage.md) tile opens a lightweight summary and useful breakdowns. Labels follow the chosen grouping. Preserve billing mode and certainty, keep technical pricing internals hidden and avoid building a comprehensive analytics UI before raw-data capture is correct.

## Information hierarchy

The home screen favors:

1. project identity, meaningful project brief and service state;
2. new/actionable operator attention;
3. what is currently working/waiting;
4. compact state of the major domains;
5. navigation and lifecycle discoverability.

Technical details are not deleted; they move to pages. Wallet owns its encrypted credential labels, protected pending login actions and restoration input; no secret appears in home summaries. The **System page** owns engine/process/configuration/lifecycle detail, generic manual pause/resume and the complete active pause-reason list. The **Health page** owns host-resource measurements, health incidents, allowed soft-incident override and remediation from the [Health sub-engine](health-sub-engine.md); it does not own generic manual pause controls. Tool pages own provider/profile readiness and configuration. Connection owns local HTTP address/readiness. Harnesses owns live/idle session and harness/model/thinking details. System owns the general operational log; individual task details own their results/errors. There is no standalone Results/Activity tile, page or attention source. External activity log and History retain their distinct existing meanings.

A concrete blocker may be summarized on the related home tile so the operator knows *where* attention is required. The complete cause, evidence and remediation can live on its page. Long errors, paths, URLs, model names, and version strings must not inflate the root layout.

## Responsive and live behavior

Live updates must not flicker, move focus, reset page scroll, discard drafts or flood scrollback. A viewer's focus, page, scroll position and expanded presentation are local. Accepted chat/Wallet seen state is project-shared, without sharing those navigation choices. The experimental [Sounds & notifications](notifications.md) control remains accessible throughout project pages/chat and does not gate visual attention.

Pretty one-shot snapshots may reuse the same information hierarchy without pretending to be navigable. Raw output remains labelled plain sections and need not imitate the tile geometry.

When an enabled synchronization domain, tool, chat, health monitor or other subsystem produces an actionable issue, it marks its own tile/page through the shared attention presentation rather than inventing a modal global alarm. Lifecycle/pause state remains summarized in the relevant tiles, with detail on System; do not add another state badge to the identity header. The operator remains in control of navigation.

The brief is a parsed paragraph with original generation time, not raw Book syntax or a history dump. Opening the dashboard never generates it. Reduce secondary tile copy/whitespace to retain the identity/brief/grid without normal scrolling. Discoverable Discuss report opens a new snapshot-seeded chat; Refresh report is an explicit shared generation request, coalesced across viewers and subject to task pause and actual resource availability. All viewers read the same saved result without sharing local focus/drafts.

## Acceptance outcomes

Exercise the dashboard at standard Windows terminal size, a moderately reduced VS Code terminal, wide/fullscreen sizes and live resize. The complete home screen, including the prominent full-width shared Promptbook/project header above the grid and lifecycle state within System/related tiles, remains visible without scrolling in all normal cases and uses the available space sensibly. The header cannot be mistaken for an independent tile and remains recognizable through live updates/resize. Long paths/versions/URLs do not force the root taller.

Move focus through every tile: double border/bold heading never changes its dimensions or shifts content. Keep state visible in tiles without an extra pause badge in the identity header. Include Wallet within the normal-size no-scroll layout.

Create simultaneous attention in several domains. New items are conspicuous without moving focus. Display a calling chat message: its alert clears everywhere but its question still waits; an offscreen message and other domains remain unseen. Explicitly mark a Wallet action seen or reject it, and verify Health warnings are unaffected. Reduced motion preserves the meaning. Test the full [notification acceptance outcomes](notifications.md#acceptance-outcomes).

Open every tile with Enter. The home grid disappears and a full page is shown; long pages scroll inside their content while stable controls/context remain usable. Escape returns to the same home focus. No page, avatar, log or background refresh obscures required controls or mutates engine state merely by being viewed.

## Rendering under slow or hidden terminals

Keep state/evidence collection independent of presentation. Coalesce superseded invalidations and pending frames; bound repaint rate and queued terminal output. Respect output backpressure asynchronously without blocking engine work, input or durable event/usage persistence. A hidden, minimized, throttled or slow terminal must not accumulate an ever-growing queue of obsolete full screens.

Use one bounded per-terminal animation/render scheduler and shared monotonic frame time for the dashboard, agent character and [terminal status/title](terminal-title.md#animation-and-reassertion), including nested chat views. Different animation rhythms derive from that clock, not independent title/avatar/dashboard intervals. Snapshot polling and event delivery remain separate from rendering; redraws never generate sounds or new attention.

When viewing resumes, render the latest coherent snapshot at the current size rather than replay every missed frame. Discard redundant presentation frames only, never actual messages, usage or evidence. No viewer or output stall may stop an independently running engine. This is a required behavior, not a claim that the reported freeze has a confirmed root cause.

Exercise sustained work while a VS Code/other supported terminal is hidden, then restore/resize it: current state and controls appear promptly without a backlog flood, lost events, unbounded memory growth or an engine stall.

## Harnesses replaces Current work

Replace the existing early Current work/log home tile with **Harnesses**, including its navigation target; do not leave the old panel beside it or only rename a detail page. Keep the compact summary in the normal no-scroll grid: open/working/idle/waiting sessions and meaningful attention, with actual agent/task context when space permits. The page lists sessions, including idle open ones, then opens common selected-session detail under [dashboard details](dashboard-details.md#harnesses-page) and [session control](harness-sessions.md). This is not the System log, External activity log, tool catalog or Tasks page.
