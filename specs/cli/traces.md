# Per-task execution audit

[Main specification](../_main.md) · [Task identity](task-identity.md) · [Trace configuration](trace-configuration.md) · [Raw usage](usage.md) · [Storage and Git](storage-and-git.md)

## Literal source-filename mapping

This mapping applies to tasks with actual project sources. An engine-defined [system task](system-tasks.md) without a Book retains attributable definition/run evidence without fabricating a project filename or source-named trace directory.

For a canonical Task Book, the root audit directory is **`traces/<task-file-basename>/`**. Take the actual source filename, remove only its final `.book` extension and use the remaining text **literally, one to one**, as the directory name. For legacy Markdown sources remove the final `.md` instead. Do not derive this component from the opening TASK name, normalize it, slugify it again, strip a date, change case/diacritics, add a hash or allocate an ID.

For example, `tasks/2026-10-19-1205-browser-repair.book` maps to `traces/2026-10-19-1205-browser-repair/`, even if its declaration is `TASK Restore the browser — 2026-10-19 12:05:00`. A custom task-source directory changes neither the filename nor the project-root `traces/` destination. This storage convention makes the source file and evidence directory immediately pairable; it does **not** replace the normalized declared name as the task's logical identity.

Record the declared task name, actual project-relative source path and source revision alongside evidence. Retries, repairs, recurring occurrences and task-scoped TURN TO consultations remain distinct records under the same source-named directory; they do not refresh the filename/date or create task IDs. Newly created follow-ups use their own actual source basenames.

Preserve literal filename characters supported by the workspace filesystem. Diagnose an invalid/empty basename, unsafe path or conflicting source-to-directory mapping rather than silently inventing another name. Different active sources with the same basename, including `.md` versus `.book`, must not silently share or overwrite task evidence. Resolve that source conflict explicitly before using the ambiguous audit destination; do not repair it by appending an opaque suffix to the trace directory.

Legacy Markdown can contain several task sections in one source file. Its literal source-named directory contains separately attributed section/attempt records, identified through declared names and source revisions, without merging results or inventing task IDs. Canonical one-Book-per-file tasks retain the direct one-to-one pairing.

## Renames and existing evidence

Changing a declared TASK name changes logical identity but does not by itself change the trace directory when the filename is unchanged. Changing/moving a file without changing its declaration preserves logical identity; changing its basename changes the destination for new evidence. Reconcile attributable history, source revisions and links deliberately. A safe coordinated source/trace rename may move owned evidence; never merge an occupied destination, erase old attempts or attach another source's records merely because a name matches.

Existing name-derived trace directories remain historical evidence, not proof that the old naming rule still applies. Preserve and link them to their verified source/task provenance; when safely migrating their location, use the exact source basename. Ambiguous legacy attribution is diagnosed, not guessed from a similar title. Inspection alone does not rename files or directories. No identity migration or re-execution is needed merely to adopt the storage convention.

## Evidence

Retain success, failure, interruption, recovery and human-chat waiting records from the first attempt onward. Preserve chronological harness/attempt/occurrence boundaries and one consolidated readable stream of **available, privacy-filtered harness output**: permitted prose, operation metadata, errors and diagnostic/reasoning material actually provided. Browser/desktop live tool-result contents, input payloads, clipboard values, scripts and image/base64 data are withheld before storage, including diagnostics; an omission is explicit rather than represented as complete raw output. Unknown, truncated or private reasoning is labelled unavailable, never fabricated; Teacher/Fixer use only actual evidence.

Record source revision, selected agent/harness/model/thinking level and versions, actions, checks/formatters, external effects, linked chats, commits and synchronization/recovery outcomes. Preserve finest available [structured raw usage](usage.md) separately from harness text and video in this evidence area, with execution/owner/initiator and occurrence/attempt/time provenance. Monetary totals and dashboard caches never replace raw records. Distinguish contexts using different execution settings. Dashboard/API links use the actual saved source-filename-based path; a missing path is never reported as saved.

## Browser video and secrets

Browser video is off by default. When explicitly enabled, capture playable project-browser actions owned by the task in headless/headful mode, with relevant tab transitions and segmented attempts/occurrences. Exclude unrelated desktop, user browser, other project or next task and the whole [user-controlled tab interval](browser-tab-control.md#exclusive-control-and-handoff). Suspend capture around known protected Wallet/sign-in intervals and exclude protected credentials and secret material. Label omitted intervals; unknown sensitive visual content cannot be reliably recognized or anonymized automatically. Disabled, unsupported, failed or partial capture is explicit. Optional evidence failure does not unnecessarily block safe work. Required evidence may be an acceptance condition.

[Trace policy](trace-configuration.md) decides whether eligible privacy-filtered technical evidence joins the task's **one result commit**, with accepted changes, TASK DONE, follow-ups and task-internal agent messages. Human-facing messages saved in scoped conversation batches are linked, not retroactively absorbed. Commit metadata uses `Task-Name: <name>`, not TASK ID or filename identity. A commit cannot contain its own SHA in its tree; retain post-commit events without a bookkeeping commit loop.

New browser recordings remain unconditionally ignored in `traces/<task-file-basename>/local/video/`, regardless of the legacy video-ignore setting. [Computer Control](computer-control.md) uses ephemeral live frames by default and optional bounded local screenshots in ignored `.ptbk/`; it never records desktop video or owner-view frames. Technical desktop trace events contain operation metadata and outcome, not screen or clipboard contents.

Local `.ptbk/` holds live ownership/recovery, read markers and system diagnostics; `chats/` holds durable conversations. A diagnostic with no task does not receive a fake task name or filename. Trace copies are evidence, never executable Books. Preserve unresolved-effects evidence across restart, failure and Git revert without automatically repeating external work.

Redact before storing/displaying. Never version browser profiles/credentials or newly captured images. Known-secret/token redaction cannot identify every sensitive statement in ordinary task prose, and opt-in local visual recordings may show private content. This change does not erase historical artifacts or Git history. Retention/truncation is visible and protects pending-work evidence before optional capture.

The independent [external activity log](action-log.md) uses this exact source-basename mapping under `actions/`, with one Markdown record per logical external action, including meaningful failed attempts. Its audit is versioned even with ignored traces and survives later task failure. Traces may link it but are not its sole durable replacement. Pure reads/downloads remain ordinary evidence; reading that changes external state, such as marking an email read, is a logged action.

## Acceptance outcomes

Use a Task Book whose filename differs from its TASK name: its trace directory exactly equals the filename without `.book`, including date, case and other supported characters. Repeat with a custom source folder, retry, recurrence and TURN TO exchange: no alternate slug/hash or new task ID appears. Test `.md` compatibility, multi-section attribution and basename collisions without mixed evidence. Rename a declaration and a source basename separately; preserve logical identity rules, history and verified links, including old name-derived directories. A shadowed duplicate never acquires another task's records. Video remains playable/attributed/redacted and capture failures never invent saved files.
