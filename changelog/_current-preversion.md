- Refresh the GitHub and npm README with local setup, company deployment, a highlighted Book example and an explanation of how agents carry project context across tasks.

- Add project-wide configurable decision autonomy with CLI/App setup, human-only reusable precedent, explicit supersession and agent review, and native External Activity Books with cross-references and independently preserved audit and recovery.

- Standardize glossary terminology across Engine and App: CLI `console` and `--no-console` replace the old command and flag without aliases; migrate Book `TEAM` to `TURN TO` and `TASK PURPOSE SYSTEM` to `TASK PURPOSE OPERATIONAL`; distinguish Tool, Harness Tool, Browser Tool, Built-in/Core/Specialist Agents, Billable Agents, Content/Operational/Engine-owned Tasks, External Activity and Trace. Preserve v1 wire compatibility and user controls.

- Extend the combined maintainer release to dispatch and verify the actual dashboard deployment at app.ptbk.io and signed UI publication for engines accessed over Relay. Reuse exact GitHub Actions run IDs on retries, require green App main CI, preserve signing and UI update policies, and report web failures independently of local engine/desktop updates.

- Add a Windows maintainer command and VS Code release terminal to publish a prerelease, safely update local engines, wait for the matching verified desktop installer, and update the installed native client and its managed CLI without downgrading or force-stopping project engines.

- Document the approved headless browser audio routing behavior and add a real-browser compatibility probe for silent host output and independent per-tab capture. No production audio behavior changes in this spike.

- Introduce Decision Books, an engine-owned inbox of human choices with impact, append-only attribution, project references, scoped task checkpoints and a CLI/App review surface.

- Show provider-reported account usage, credits and reset times in each harness detail in the Console and compatible App Settings. Refresh without inference; unavailable and stale data are explicit and routing is unchanged.

- Report only project-authored agents towards licensing via a separate signed specialist count, excluding core roles and Expert while preserving total inventory and compatibility with older dashboards.

- Fix approved JavaScript Agent Skills on hosts where the temporary directory uses a symlink alias (including macOS), while retaining the restricted Node file permission boundary.

- Keep the engine UI available: load the last verified UI before the engine's web origin opens (no fallback page after a restart), retry a missing UI after 30 s, then 1, 2, 5, 10 and every 15 minutes instead of hourly (with every signature, provenance, revocation and compatibility check), and make the fallback page say why no UI is served (installing, safety delay, store unreachable, refused release, manual policy, unconfigured build) and reload itself into the App once the UI is installed.

- Make the VS Code release terminals and branch-pulling script non-interactive for clean Git merges; stop on actual merge conflicts instead of opening the commit message editor.

- Let authorized App users approve and prioritize a specific engine update in manual mode using passkey step-up, without changing the saved policy or interrupting active tasks.

- Automatically install or repair selected Claude Code on Windows when its npm launcher cannot start. Use a clean per-user prefix with native dependencies and postinstall enabled, retry once, and register only a verified executable.

- Create durable external activity cards as soon as a concrete effect is planned: keep the immutable brief, destination and impact separate from execution methods and attempt history; expose planned/in-progress status and the new card fields in the Console and App.

- Connect task agents to external MCP servers over Streamable HTTP, legacy SSE or approved local processes. Use standard Agent Skills through `SKILL` and `SKILL MCP`. Choose preferred services with `USE` and `USE MCP`, including inherited and task-specific preferences. `USE REST` is reserved for a later release.
- Manage integrations from compatible Apps and `ptbk integration`. Preview imports, approve sources and scripts, and keep project API keys, bearer tokens and OAuth grants in the encrypted Wallet. Waiting tasks can resume after the owner supplies access.
- Expose the durable external activity log to compatible App versions, using the Console’s existing views and impact calculations. Project managers can inspect recorded effects without retrying them.

- Show real live task phases and the most recent display-safe harness activity in the App’s Working now list; keep waiting or silent work honest and update it through existing task events.

- Report the running engine source revision and npm publication time, and retain the verified UI release publication and installation times separately from update checks. Older installations with missing historical metadata remain explicitly unknown.

- Print the final project path and copyable dashboard command after attended App-paired initialization, and offer direct dashboard shortcuts for projects initialized within the last 24 hours in bare `ptbk`, without changing the current directory or starting a service implicitly.

- Give chat agents and delegated tasks the actual content of uploaded text attachments and verified project paths for other files, not just Markdown links. Existing App and Console attachments remain usable after restart.

- Let idle ordinary agents search for authorized work autonomously even when other agents work or their own unstarted tasks are held or scheduled. Reserve agents through the same scheduler, avoid duplicate enquiries, and expose passive scheduler status and next known deadlines to compatible App versions.

- Install a paired project from the browser as a fullscreen web app with its actual project display name and opaque, maskable Promptbook launcher icons. Project names stay behind the existing passkey session.

- Keep configured AI harnesses through temporary provider failures and exhausted limits, finish setup without waiting, use compatible available alternatives, and show retry deadlines instead of requesting sign-in. Preserve explicit MODEL requirements and resumable work.

- Prevent routing deadlocks: independently resolve compatible execution defaults for Fixer repairs and for named agents when Router is unavailable, let an incomplete Router bootstrap without routing itself, recover old dormant assignment locks without disturbing active or checkpointed runs, and explain/recheck outstanding routing waits. Preserve explicit MODEL constraints and task eligibility.

- Show sign-in requests only for AI tools explicitly enabled for a project. Unselected and disabled adapters remain in the optional add-tools catalog and never request login automatically. Keep explicitly selected but incomplete hosted tools configured during paired onboarding, without keeping any unverified credentials.

- Recheck an idle agent's goals after one minute, then two, four, eight and progressively up to 24 hours. Save each agent's schedule across restarts, carry existing projects onto the new cadence, and restart the progression after useful work or relevant goal/tool changes. Respect the agent's readiness and pause rules and automatically execute useful tasks through the normal scheduler.

- Keep the attended App-paired initializer open until the owner has registered a passkey and reached the authenticated project wizard. Renew the 30-minute setup link and QR code in the same terminal on expiry; leave explicit machine-readable and one-shot commands unchanged.

- Let an operator prioritize the pending engine update in Settings. It takes the next safe maintenance slot after active work finishes and keeps the configured update policy.

- Share one versioned Windows CLI store and launcher selection across native setup, App pairing, PowerShell, Git Bash and desktop startup. The two shell launchers use the same verified Node and CLI, and existing project installation pins stay intact.

- Add explicit Ctrl/Cmd+C and Ctrl/Cmd+V text transfer for the App remote browser and native desktop viewer. Negotiate live channel v3, preserve v1/v2 navigation/input compatibility, and keep transfer contents out of logs, session state and the agent's tools.

- Complete first-owner setup in the browser tab that paired the project, even when the installer runs over SSH or in PowerShell. The terminal still prints a fallback link and QR code.

- Ask what Promptbook should help with during project setup, show an example and make it clear that a description is optional. The App and Console review show what will happen on confirmation without repeating the project name and folder.

- Open the first project setup page in the default browser from an interactive Windows terminal. The paired CLI setup ends with the QR code and the full owner setup link for manual access.

- Use Git's configured commit email for Promptbook commits.

- Wallet can use an existing identity-provider session before asking for a replacement password, and offers manual sign-in from the selected Wallet item. Returning the tab now tells the owner when the provider or account still needs attention. A paired local Console keeps its local sign-in viewer and also shows the link to the Wallet item in the App.

- An owner can explicitly switch a private Wallet sign-in to the primary desktop of a supported interactive engine host. Returning from the desktop goes back to the same reserved tab. Only a separate, verified tab hand-back can complete a pending login.

# Unreleased

- On Windows, verify harness launchers before login or inference and try a working copy when a stale launcher fails. Reuse verified managed installs across shells and let an operator select a machine-local executable with `ptbk tool executable`.

- Record the 0.119.0-101 release-video access recovery: the saved ElevenLabs owner login and provider alternatives did not restore access to the required narration voice; publication remains blocked.
- Check for task continuations before idle harness maintenance when a Wallet request, chat reply, browser handoff or prerequisite task clears the wait. Retry routing immediately when refreshing the tools restores a usable route.

- Show what Chatter's brief means for the project: results, material delays, next steps and concrete requests for the owner. Routine Promptbook repairs and diagnostics stay in the detailed views.

- Let setup and ordinary tasks continue when the last or only project browser is missing, disabled or unavailable. Show browser-specific limitations and recovery actions without falsely placing the entire running engine in a tools wait. Harness/model and account restrictions remain in force.

- Keep the Windows title-bar icon in sync with theme changes in dedicated live-browser windows.

- Continue unattended work sooner after a failure. A task stopped by a provider outage or a crashed harness is tried again at least every hour instead of waiting up to a day, and a task that failed only because other work kept its files continues about a minute after the files are released.

- Tell the chat a task was requested in when the task fails for now: its agent writes once what went wrong and when it tries again, so the work no longer stops without notice. No reply is needed.

- Do not close a website sign-in opened from the App's Wallet after two minutes without input. Reading a code from a mailbox or approving on a phone no longer throws the started sign-in away; it stays open for up to ten minutes. When the engine does end it, the log says why instead of claiming that you ended it.

- Accept a sign-in through Google, Apple, Microsoft, GitHub or Facebook on services that do not show your email address. The account you enter or choose at the provider now confirms the requested account. A different account, or another address shown by the service, is still refused, and the Console says how to show the right account.

- Update a busy engine without waiting for its queue to empty. After six hours of a pending automatic update, let work already in progress settle, hold new starts, and resume the queue after the verified restart. Show why the update is still waiting.
- Give older ready work a regular turn even while new high-priority tasks keep arriving. Configured priorities and agent/file ownership stay in effect.
- Date the built-in update task from an actual discovery or run, rather than from January 1970.

- Use `main` for engine development, CI workflows, and server deployment links now that the Reborn development branch is retired.

- Trust a second, independent staging release key for the signed App UI. Releases signed with the original key keep installing.

- Discover all 960 npm ptbk versions and queue 33 missing release-video tasks, from published 0.119.0-135 through 0.119.0-176, with exact publication metadata, preceding published versions, matching tag commits and per-version status files. Preserve existing tasks, publication receipts and protected voice-access work. For releases without npm gitHead, record registry provenance matching the release commit and package digest. Discovery performs no uploads.

- Build the private App UI for each tagged desktop release. GitHub Actions was treating the release tag as the selector value, sending Windows and macOS installer builds to a base-branch artifact that did not exist.

- Publish the Book VS Code extension to the Marketplace again. `npm audit fix --force` had downgraded `@vscode/vsce` to 3.9.1, which has no trusted publishing (`--oidc`), so the `vscode-extension` job of every release from 0.119.0-171 to 0.119.0-174 failed. vsce is back on 4.x, its vulnerable `minimatch` is overridden to a fixed version, and a release test keeps vsce at 4 or newer.

- Stop releasing the Android app. The release workflow no longer builds or publishes the APK; its job stays commented out in `publish.yml`.

- Use the current blue Promptbook mark for Windows Setup and the installed CLI shortcuts.

- Share one local project list per OS user across the native desktop Console and the CLI, including PowerShell and Git Bash on Windows. The OS account's home determines discovery, so shell-specific home and app-data paths no longer split stopped projects, active engines or pending setup. Older alternate registries are left untouched.

- Suggest a display name for a new App project owner and let members edit their own name in Settings. On the engine host, use `ptbk members` and `ptbk members rename` to manage the same names without changing access.

- Check npm for engine updates even with queued work or paused projects. Show the running and offered versions in the App and Console, and request a one-time update with `ptbk update` or **Install once** without changing `updates.isAutoUpdateEnabled` in `ptbk.json`. Stable engines do not offer prereleases.

- Give the App's Wallet browser popup a viewport that follows its content area, more responsive hover and pointer input matched to the displayed frame, and Back, Forward, Reload and address navigation within the sign-in scope. The installed app uses the same controls over the private local engine pipe. Older Apps retain the existing protocol.
- Show readable tool activity in Console chats, with the original tool name next to it and no tool arguments in the progress line.
- Start releases sooner on GitHub's 20-job free plan. The release check runs Windows on Node.js 24 only (Node.js 22 is still checked on Linux), which removes five of its ~26 jobs, and the version commit no longer repeats the Android branch check. 0.119.0-161 waited more than 30 minutes for runners held by pull-request checks.
- Shorten the release check's slowest jobs. Linux on Node.js 24 runs in two shards (12.5 minutes unsplit, the slowest job of 0.119.0-162), and the shard balance uses current test durations: the slowest of the five Windows shards had 25% more tests than the average. The first macOS shard gets fewer tests for its other checks; it finished 3 minutes after the second.
- A release no longer makes its own tarball unavailable. 0.119.0-164 asked for the tarball right after npm listed the version, and npm's CDN served the cached 404 to every user for five minutes. The release then failed although npm had published it, which also held back its Windows installer. The check now waits for the tarball with a request that bypasses the cache, and only then installs it, retrying for up to seven minutes.
- Show a Wallet login request or chat question only once in Home attention. The affected tasks keep their waiting state and link to the specific request in the App and Console.
- Use the initial brief's language for new project content, including the first Expert task, task and chat names and Chatter's briefs. Adam reads the live `language` preference from `ptbk.json` through `LANGUAGE {Project language}` and passes it to its descendants without changing the app's display language.
- Choose multiple local models during App and Console onboarding. The engine shows an exact suggestion for the host, preselects suitable installed models and offers general-purpose Ollama Library candidates from different publishers. Catalog refreshes do not need a Promptbook release, and public metadata is cached with offline fallback. Explicit picks are tested separately and share model downloads across projects using the same Ollama instance. The existing App onboarding protocol renders the model picker without an App update.
- Check selected hosted harnesses concurrently in App onboarding and handle sign-ins one at a time. Skip an individual sign-in or key form when another tool passed or can still sign in. The review lists the verified and skipped tools separately.
- Report a Claude Code executable that cannot start as an installation problem, and explain how to continue when Qwen Code is configured for an OpenAI-compatible API key rather than a Qwen login.
- Show saved Wallet logins in the App and Console by last use, newest first. Never-used logins follow alphabetically, and waiting requests keep their separate section.
- The Wallet works on Windows when the engine was started from PowerShell 7. It showed "Unavailable on this computer" with `Windows data protection failed: ConvertTo-SecureString ... the module could not be loaded`: Windows PowerShell inherited PowerShell 7's `PSModulePath` and could not load its own security module. The Wallet key is now protected through .NET DPAPI directly, without that module and without the inherited module path. Keys saved by earlier versions still load.
- A project paired with the App no longer opens on "Něco se pokazilo" after initialization. `GET /me` reports `ai-tools.read` and `ai-tools.manage` only to App UI 0.2.6 and newer: the published UI 0.2.5 validates the permission list strictly and refused the whole page.
- A publication waits for the release commit's check while it is queued (up to five hours) instead of starting a second complete matrix after 90 minutes, which only queued behind the first and released nothing for 0.119.0-144 and -146.
- Ordinary pushes and pull requests run a light GitHub check (Linux on Node 22 and 24, Windows on Node 24). The full matrix with macOS, Windows Node 22 and the desktop installers runs for release commits, the publication's validation and on manual dispatch, so a release check no longer queues for hours behind feature branches on GitHub's 20-job free plan.
- Import the running engine’s @Manual and @Specs knowledge into agents, chats and tasks. Browse both in the CLI Console and preview an agent’s recursively resolved draft with Ctrl+R. The built-in names take precedence in existing projects too. Same-named project Books get a diagnostic and their files remain available for renaming.
- Show the App address of a paired project in the global Console, including in raw output. Press O to open the selected project's address in the browser.
- Show the App's 5×5 project fingerprint beside its text code in the terminal during pairing and owner setup, on the App page in the Console, and in App connection status. The pattern is still readable without color. Raw and JSON output are unchanged.
- Open Console tiles and list rows with a single click, use the wheel to scroll, and click visible shortcuts in the Console, chat and Book editor. Keyboard navigation and existing confirmations still work.
- Recover unresponsive headless project browsers automatically when the managed profile can be restarted without interrupting another task, project or a user's tab. Existing browser sessions remain in the profile.
- Give the paired App editor the current engine's Book keywords and MODEL vocabulary, without loading the CLI package in the browser.
- Keep release checks moving. Pushes that only change project reports, tasks or chats no longer queue full CI. Windows checks run the native helper test once per Node version, and only the installer checks run again when App main changes. The engine can publish while those installers revalidate. Stuck test shards now have a 30-minute job limit instead of an hour.
- Stop the onboarding test console before removing its working directory on Windows. The old cleanup order left the console running indefinitely. If a branch run is still queued after an engine job fails or times out, the release no longer starts a second complete test matrix.
- One GitHub check per branch: a newer push, or the pull request of that branch, cancels its superseded check (a pushed pull-request branch used to run the full matrix twice), so a release check no longer waits for Windows and macOS runners held by outdated commits. Release commits are never cancelled this way.
- `npm version` (and `npm run prerelease`) finishes in about a minute: it runs type checks, the build and release validation (`npm run check:release`) instead of the ~40-minute complete suite, which the hosted check of the tagged commit already runs before npm gets the release. It refuses a commit whose hosted engine check already failed instead of burning a version number on it.
- The global console lists a project as `initializing` as soon as the App's install command starts engine setup. Enter resumes the saved setup, and the same row follows the project into its final folder.
- Isolate the global console lifecycle test from saved onboarding drafts in the developer's home. A real setup in progress no longer blocks the prerelease checks.

- Repair AI tool sign-in from the paired app after initialization. Owners can verify and replace project credentials without SSH; sign-ins belong to their gateway session, keep the previous credentials until verified, and resume chat replies once authentication works again.
- Report actual UI update deadlines and offer Check now under the existing signed-release policy. Delayed, revoked and pinned releases keep their verification rules; a failed check leaves the periodic timer armed.
- Check public certificate logs hourly against this engine's retained public keys and show unexpected certificates or lookup failures in Security. Legitimate renewed keys stay recognized across restart.
- Show complete recovery commands for pending initialization, report remaining approval-code attempts, print compact JSON, and launch workers from the running build instead of another dist directory. The Android smoke check recognizes the current categorized setup commit.
- Unattended agents keep working toward the requested outcome when a website presents a CAPTCHA. Browser tools point public research to original sources, and a detected challenge alone no longer opens a tab handoff or a missing-password request.

- Reopen a project passkey prompt in place during owner setup, joining, sign-in or confirmation. Switching to unlock a password manager no longer means starting the flow again.

- Give chat and task agents explicit technical recovery and escalation instructions, including task delegation for unavailable chat tools and the order of browser recovery before human intervention.

- Desktop update checks stay quiet when there is no newer installer. A compact **Update available** button opens a matching installer from the project chooser, console or open project.

- Keep the Windows notification area, title bar and taskbar icons visible in light, dark and mixed themes, including pinned shortcuts when Promptbook is closed.

- Publish ptbk to npm through trusted publishing (GitHub Actions OIDC) instead of the `NPM_TOKEN` secret. The token had expired, so 0.119.0-134 and -135 passed every check and then failed with `404 Not Found - PUT https://registry.npmjs.org/ptbk`. Publication now fails early on an npm older than 11.5.1, and a refused upload explains how to check the trusted publisher. The trusted publisher must allow `npm publish`, not only staged publishing: otherwise npm answers `403 OIDC permission denied for this action`.
- Fix the package check (`npm run test:package`), which failed on every platform and blocked 0.119.0-136: it still expected the Expert bootstrap commit in the former `ptbk: ` subject format instead of the categorized `` `ptbk` `task.result` - `` format.
- A transient GitHub API error no longer fails a release. One `HTTP 500` while the publication was waiting for the branch check run stopped 0.119.0-137 before npm. Reads now retry server errors, rate limits and network failures up to six times with growing pauses. Client errors and writes, such as re-running failed jobs, still fail at once.

- Export `Book` and the dedenting `book` template tag from `ptbk` for browser and Node.js consumers. Books support source-preserving edits to names, commitments and MODEL alternatives. The VS Code extension highlights embedded Books in JS, JSX, TS and TSX.
- Use the user’s Git identity and signing configuration for Promptbook commits. The author name includes the responsible agent, or Promptbook when no agent is known. Remove the legacy coding-agent Git identity and signing-key overrides.

- Set up the first passkey on a new DigitalOcean Droplet in the browser. The project verifies the provisioning DigitalOcean user, team and Droplet before opening its existing passkey ceremony.

- Offer Local models last in CLI and paired setup with an engine-calculated additional disk estimate. Both pickers preselect detected installations and keep optional integrations under More. A local-only paired project prepares and verifies its credential-free model on the engine host.

- Foreground service shutdown gives runtime cleanup one shared deadline after work settles. It stays alive to release the project lock and exits even when a provider leaves a handle open.

- Browser setup warns before project creation when Linux cannot protect the Wallet key. The review explains which login features are unavailable and how to restore them.

- The owner of a running project can reconnect an expired native AI account from the browser. An older Claude project can move its implicit shared login to a private profile after successful verification.

- New projects give native Claude Code its own account profile throughout installation, sign-in and execution. Concurrent projects no longer rotate the same refresh token.

- Gemini setup distinguishes a saved API selection from a Google login. A failed provider check shows its redacted diagnostic and offers sign-in again.

- Changing AI tools during setup cancels the previous check and discards its progress and login prompt. Only the latest selection advances.

- Claude Code offers an Anthropic API key directly from browser sign-in. The engine verifies it through a real request before saving it in the project’s ignored `.env`.

- Browser setup reads Claude Code's native OSC 8 authorization links on headless servers. HTTPS links in the fallback terminal open in a separate tab.

- Reconcile the historical execution-repair request for the release-discovery learning task with its successful Teacher run and engine result commit. Record the verified routing and completion evidence without changing execution requirements, learning boundaries or task completion state.

- Reconcile the project's Fixer and Chatter Books with the supplied core templates. Add Fixer's requirement-change, retry and duplicate-action safeguards and Chatter's project briefs and owner-directed coordination rules, preserving existing consultation policies, team membership, learned instructions and learning boundaries.

- Discover 38 missing published ptbk releases from 0.119.0-54 through 0.119.0-132 and queue one bounded release-video task per version, preserving exact npm metadata, matching Git revisions, published predecessors and existing publication/access records. Discovery performs no uploads.

- Recover from transient GitHub Release creation failures, which blocked the Windows installer of `0.119.0-36` with HTTP 500 after npm publication had passed. The installer and VS Code asset publishers share bounded creation retries, reconcile the exact tag before retrying, and reuse concurrent releases and their assets. Authentication, validation and uncertain lookup failures still stop publication; asset integrity checks and npm validation remain required.

- Diagnose the 2026-10-24 project health check: Adam's invalid prose MODEL was already corrected on 2026-10-25. Record the passing full lint diagnosis, accepted legacy warnings and remaining migration/historical-link warnings, and classify the check as system maintenance without changing agent restrictions or historical references.

- New projects start with an encrypted Wallet. Its local owner can view the same 12 words for recovery across restarts until they confirm saving them. Confirmation preserves existing logins.

- Fix the desktop end-to-end check, which failed on every platform as soon as CI could build the bundled App: its own cleanup stopped the second project after the fixture had already deleted that folder, so the stop could not start (`spawn node ENOENT`). The fixtures already stop their engines before removing them.
- The README shows the status of the latest publication and the current npm version. The badge uses shields.io because GitHub's own badge reads `publish.yml` from the default branch, where it is an older, unrelated workflow.
- When GitHub has no Apple Silicon runner for the native Computer Control helper (0.119.0-120 was never released for this reason), the publication cross-compiles the same arm64 helper on an Intel macOS runner (`node scripts/build-computer-helper.mjs --cross`). Local builds on Intel Macs still skip the helper.
- The npm package is released whenever the engine checks of its commit pass. Before, any failing desktop job blocked it: 0.119.0-128 passed every engine test and was still not published, because the desktop UI could not check out the private App source. Now npm, VS Code and Android depend only on the engine checks (`check (...)` jobs); the desktop installers additionally need the desktop jobs, and when they are withheld the `desktop-withheld` job fails so the incomplete release stays visible. A release also no longer fails when App main cannot be resolved (missing `PROMPTBOOK_APP_READ_TOKEN`).
- A check run cancelled by a job timeout now gets the same one re-run of its failed jobs as a failed run. Before, the publication validated the whole tag again: for 0.119.0-126 that took another 60 minutes, hung the same way and cancelled the release.
- The package check (`npm run test:package`) can no longer hang a release. On Windows runners it sometimes never ended after reporting success, until the 60-minute job timeout (0.119.0-125/126). It now exits explicitly once the result is reported, bounds the cleanup of its disposable folder, and a 15-minute watchdog fails it with the list of what is still running.

- Remove the VS Code extension test that compared it with the desktop Monaco editor adapter. The desktop app now hosts the bundled project UI and no longer has that adapter, so the test failed every check with a missing module.
- The Windows installer report-dialog check no longer fails when it reads the clipboard at the moment the dialog is writing the report ("Requested Clipboard operation did not succeed"); a busy clipboard is read again until the deadline.
- When the repository secret `PROMPTBOOK_APP_READ_TOKEN` is missing, the desktop UI build now says so and how to set it, instead of failing on the private App checkout with "Input required and not supplied: token".

- Add `npm run link:global` for contributors: it builds the checkout and links the global `ptbk` command to it, so `ptbk` on PATH runs the repository's current state. Self-update recognizes the link as a source checkout and never overwrites it. The script refuses to replace a global installation that live engines still run from (`-- --force` overrides), and it reports when another `ptbk` comes first on PATH.
- The Windows and macOS desktop apps bundle the production project UI from `webgptorg/app` main. The app discovers local projects and opens them over an authenticated OS pipe without an account, pairing or a running HTTP dashboard. Remote web access and the CLI console keep their existing entry points.

- Add `--global` to `ptbk restart`, `stop`, `pause` and `resume`. Without it they control the selected project; with it they control every discovered active project from any directory, report independent outcomes and leave stopped projects alone. Global restart preserves each project's launch settings and never opens dashboards; stop keeps graceful/force and per-project timeout behavior.

- Serve the platform's signed setup UI before project creation, following App contracts at `60958c0b`. Published npm and native package candidates use an immutable staging profile with the exact hash-checked staging policy, default UI store and engine domain. Initial paired setup approves only the first verified bundle without its delay; later updates retain normal delays and get an eligibility recheck. Production still refuses staging trust and published builds refuse conformance trust.

- Complete the browser setup contract: secret API-key prompts with real provider verification, Claude Code's native returned-code sign-in, device-code flows and an owner-only native terminal fallback; report actual install/check activity, review details and pending/done setup heartbeats. Before project creation, closing a client preserves its draft while explicit deferral is refused. API keys no longer pass through the terminal page or appear in the draft/readback.

- The publication waits up to 35 minutes, instead of 10, for npm to serve a just-uploaded version. npm usually needs about 5 minutes, but 0.119.0-123 took 18 ("Your package is being processed"), so the release failed and the Windows installer was not published, although the package itself was fine.
- When GitHub cannot provide a runner for one of the two macOS DMGs (0.119.0-122 waited three times for a macOS arm64 runner), the other DMG is still published; the release stays marked as failed so the missing one is visible.

- The signed macOS DMGs of a release are built, notarized and verified while the release commit is still being checked, and only published to the GitHub Release after it passes. In 0.119.0-121 they started after the check and finished 15 minutes after it, mostly waiting for a macOS runner.

- Shorter checks on scarce runners: the check of 0.119.0-121 waited up to 27 minutes for macOS runners and its first Windows shard ran 6 minutes longer than the others. macOS is now checked on Node.js 24 only (Linux and Windows still check 22 and 24), and the real-browser tests run in the first test shard instead of four separate jobs. The separate VS Code extension job, which repeated what `check:full` already runs, is removed. Windows uses 5 test shards, and `PTBK_TEST_SHARD_HEAD_START` gives the first shard fewer test files for its additional work.

- Faster publication: a release no longer runs the whole check a second time. The release commit is pushed with its tag, so the branch push already checks that exact commit; the publication now waits for that run and reuses it. A failed branch run gets one re-run of its failed jobs (failing again fails the release); only with no usable branch run (none, cancelled or hung) does the publication check the tag itself, as before. The Windows installer that this check built and tested from the same commit is published instead of being rebuilt, and the macOS helper compiles while the check runs. Before this, every release ran about 15 check jobs twice at once, which also queued the macOS runners. `check.yml` now checks out the exact pushed commit: given the branch name, a run could test a newer commit pushed seconds later.

- Faster checks and releases: the test suite now runs in 4 parallel shards on Windows and 2 on macOS, split by measured file durations (`scripts/test-durations.json`). Unsplit, the Windows suite alone took 25-40 minutes and was the critical path of every check and publication. `PTBK_TEST_SHARD=<index>/<count> npm test` runs one shard; unset, `npm test` still runs every file.

- After `ptbk init --prepare-only --link`, confirm that pairing precedes project setup and point to first access in the browser. Keep the terminal wizard as an alternative and explain that closing the terminal preserves the running engine and draft.

- The paired-installation draft test no longer writes into the real user home on Windows. Its sandbox replaced only `HOME`, while Windows reads the home from `USERPROFILE`, so each run left drafts and a `finished-agenda` folder under the real shared projects folder and failed on the next run.

- Verify paired setup against published 0.119.0-117 and cover retries before/after completion, separate engine drafts, unsafe/occupied/symlink destinations and real permission failures in private test homes.

- Fix the Windows installer report-dialog check that intermittently blocked releases. Before the first dialog, the fixture runs the bootstrap in Windows PowerShell 5.1, and a cold start on a fresh runner alone took all 20 seconds the check waited. The first dialog now gets 120 seconds; the later dialogs, which open right after a button, keep 20.

- The Android APK build no longer depends on a single mirror for the bundled GPL sources. The Git, Bash and other upstream sources it ships are tried on `cdn.kernel.org` or `ftp.gnu.org` first, then on `mirrors.kernel.org`, and every file is still checked against the Termux recipe's SHA-256. Every download now retries every failure (up to 5 times, 5 seconds apart), including refused or reset connections and TLS handshake errors, with a 20-second connect timeout. Before this, `mirrors.kernel.org` timed out and reset connections from GitHub's hosted runners, so the APK of 0.119.0-116 failed even when re-run.

- Publishing the same release again no longer fails. When npm already serves the exact version, `npm run release:publish` verifies it instead of publishing again, which npm refuses. A re-run or a dispatch of the same tag can now complete the release assets that wait for the npm publication, such as the Windows installer.

- Fix a chat or other atomically saved file failing to save on Windows with `EPERM: operation not permitted, rename` while another reader keeps reopening it, for example a dashboard following a long streaming reply. The replacement now keeps retrying for up to 10 seconds with jittered pauses, instead of giving up after about 1.6 seconds of evenly spaced attempts that kept colliding with the reader.

- Make the release checks consistent. `npm test`, `npm run test:browser` and the desktop end-to-end checks (`npm --prefix apps/desktop run test:e2e`, also run on the packaged macOS DMG) now retry each failed test file once, alone, before failing. Their integration tests drive real processes, Git, PTYs and browsers on shared hosted runners, and each release ran about 15 such jobs twice: once for the pushed commit and once to validate the tag. One missed timing budget anywhere (a different test each time) failed the publication. A file that fails again on its retry still fails the check. A file that passes only on its retry is reported as a flaky-test warning on the run, so it stays visible and can be fixed.

- Restore the `test:browser` npm script and the Monaco check of `test:vscode`. A merge of a stale local branch had dropped both from `package.json`, so every release since 0.119.0-115 failed in the native-browser check with "Missing script". A new check verifies that every `npm run` in the GitHub workflows names an existing script, and that every script or test file an npm script starts exists.
- Document version-checked App installation blocks for Bash/zsh and PowerShell, paired AI/EXE continuation, and the independent signed UI configuration/readiness check. Keep ordinary local init and existing-engine connect available.

- Fix native Codex initialization when a catalog model is unavailable to the signed-in ChatGPT account: verify bounded same-account alternatives and retain the working model for naming and Router. Preserve OS account/temp discovery in the service, and distinguish account-store probe errors from a signed-out account. Update npm harnesses in their owning prefix after Node changes, support the registered Codex Homebrew cask, and recheck the installed version and service readiness after maintenance.

- Fix Claude Code sign-in being reported as unavailable to the background service on macOS. Service readiness checks and restarts now preserve `USER`, `LOGNAME` and the exact native credential-store selector, including an explicitly empty selector. Authentication continues through Claude Code's own store; no OAuth tokens or API keys enter restart metadata.

- The Android APK build authenticates its GitHub API requests (Termux recipe history for the bundled GPL sources) with the workflow token, both when publishing and in the Android check. Anonymous requests share the hosted runner's 60-requests-per-hour limit and had failed releases with HTTP 403.

- Repeated local model setup reuses earlier capability evidence for the identical combination: the same harness version, runtime service and version, model digest and quantization, and thinking level. The real answer is still checked every time, but the scratch-file, read-only, continuation and MCP turns are not repeated, and their outcomes say when they were verified. Only evidence where every check passed is kept, outside the project on this computer. A new harness or runtime version or a changed model invalidates it, as does an unknown version or digest. `ptbk tool setup-local --recheck` repeats the checks anyway.

- Local model setup now really checks the Promptbook tool path instead of reporting it as unknown. In a read-only turn, like a chat reply or consultation, the model must call a check tool through a temporary `ptbk` MCP bridge that serves nothing else, and relay the code it returns. A model that loads the bridge but never calls its tool fails local readiness with that cause and nothing is saved, because TEAM consultations, chat actions and browser tools would not work with it. A harness without MCP support is reported as unknown and does not block. `--quick` names this check among the ones it skips.

- Chat replies and TEAM consultations now hold the exact harness configuration they acquired, like a task does. While a chat is being answered or an advisor is consulted (from a task or a chat), its tool counts as in use, so changing, disabling or removing it asks for `--force`. After a forced change, the old revision is listed separately as current-work-only (owned by the task or by `chat {…}`) until that reply or consultation ends, and the changed saved tool is no longer reported as in use by work that never acquired it.

- A credential-free local (`authentication: NONE`) connection no longer inherits any hosted or cloud credential from the engine's environment: hosted model keys, AWS (Bedrock), Google Cloud (Vertex AI) and Azure credentials are removed for every adapter, while unrelated credentials the work itself uses (for example `GH_TOKEN`) stay. Gemini CLI's other route selectors (`CLOUD_SHELL`, `GEMINI_CLI_USE_COMPUTE_ADC`, `GEMINI_CLI_AUTH_OVERRIDE`, `GEMINI_DEFAULT_AUTH_TYPE`) are removed too, and its Google Cloud project, location and application credentials stay with a native Google login only. Because Gemini CLI fills missing variables from the trusted project's `.env`, every removed variable is now passed to it empty, so a key or Vertex selector in that file can no longer switch a native or API-key instance to another route or let an instance borrow another instance's key.

- Live tool changes now keep acquired work and new work apart. A task keeps the harness instance it acquired for its whole run, so a change saved with `--force`, a removal, or a new tool reusing the same name never switches it to another configuration between attempts. While the old revision drains, every inventory (`ptbk tool list`/`show`, the terminal dashboard, the graphical Tools page, status JSON and the App projection) shows it as a separate current-work-only entry. That entry has its actual type, variant, account/profile reference, owning task and revision, and is never shown as a placeholder browser. It is never counted as an available tool or offered to new work. A same-name replacement is a separate saved tool: it is not "in use" by the old work, can be modified without the in-use acknowledgement, and outlives that work's completion. Browsers no longer postpone a saved profile change until every task using the name finishes. Every new acquisition resolves the saved configuration, including the first acquisition by a task that was already running. An unused connection to another profile is released at once; one a task acquired keeps serving that task in its original profile while new tasks connect to the new one. Equivalent profile paths keep their connection. A mode-only change still never restarts the shared browser. An unavailable new profile is reported and never served from the old account. Releasing a drained connection leaves a replacement and other engines on that profile connected. Tool forms reach the same fields as the CLI on add and modify: variant within the type, browser profile path for every source, executable set or clear, native account context (offered only where the adapter supports one), credential-free local connections with their runtime, and local runtime service URLs. Unchanged answers save nothing, including an explicitly saved official endpoint. New `ptbk tool modify --clear-account-profile` returns to the default login. A variant change that would silently drop an account context the new adapter cannot use is refused.

- A technical failure of a harness call (not quota, sign-in or cancellation) now moves the task to the next ready instance of the same variant before the failed one is retried, without the error backoff and without handing it to Fixer. Only an instance on the same endpoint that serves the same model qualifies; an explicitly named instance or a disabled tool never does. The switch counts against the task's normal technical retry budget, the failure is recorded against the exact connection that failed (a late error of a replaced key or profile does not affect its replacement), and the failed instance is rechecked after five minutes, after which it is preferred again for new selections. Quota and sign-in fallbacks use the same eligibility.

- Enforce each harness instance's saved authentication mode in every adapter, for readiness checks and for execution alike. A `NATIVE` instance is ready only from its native login: ambient keys, endpoint overrides and route selectors (Gemini's Google/Vertex variables, Qwen's OpenAI/DashScope/Qwen keys, OpenCode's provider keys, Claude Code's bearer token and Bedrock/Vertex switches, Copilot's GitHub tokens) are removed from its environment, and a CLI whose own settings select an API route is reported as not signed in. Gemini is told to use the Google login and Qwen Code its Qwen OAuth. An `API_KEY` instance receives only its configured key on its own endpoint: Gemini and OpenCode use an isolated configuration home so a stored login cannot stand in for the key, and Qwen Code always selects the OpenAI-compatible route explicitly. A credential-free Qwen endpoint gets a placeholder key instead of any cloud credential.

- Safer `.env` updates from tool management. Rotating only an API key now saves and verifies the `.env` ignore rule before the secret is written and commits that rule on its own, even when `ptbk.json` does not change; if the rule cannot be established, the previous `.env` stays as it was and no success is reported. Removing the last tool that references an engine-added key keeps the key active while anything in the resulting `ptbk.json` still uses it (for example a check command, also as an uncommitted edit) or when consumers could not be searched, and this is checked again right before the key is commented out. Edits of `.env` from separate ptbk processes are serialized by a lock, and a file changed on disk in the meantime (for example by an editor) is re-read and the change reapplied, so independent edits and their audit comments all survive.

- Git synchronization no longer keeps a timer while `isAutoSync` is off: starting disabled creates none, turning it off cancels the schedule and any queued automatic cycle (a running Git operation still settles), and turning it on starts exactly one schedule however often the configuration is refreshed. Before a local commit (chat batch, manual save, tool change), incoming remote work is merged right away when it only touches files nobody owns or edits, with no running check and a clean index; otherwise the deferral names its actual reason (owned files, running validation, staged changes or an assessment that failed) and the local commit proceeds. The safety check is repeated under the Git lock right before the merge.

- Local-model setup fixtures control the host's capacity: `PTBK_HARDWARE_FIXTURE` (a JSON object with memory, free disk and accelerator) replaces the observed hardware for deterministic checks, so the local-only init check passes on a hosted runner with little RAM while a separate small-host case verifies the honest memory failure, no download and an untouched destination. The product's memory check is unchanged.

- Discover and offer updates across npm, shell, Windows desktop and macOS desktop using the running version's channel: stable installations never follow an npm `latest` prerelease; previews can follow newer preview bases and prefer their own stable release once published. Notification checks continue when automatic installation is off. The Console shows available updates, and the desktop app checks GitHub Releases in the background or through **Check for updates**, offering only an uploaded installer for the current OS/architecture. Downloads open in the browser without restarting work. Identify the shell bootstrap's writable engine prefix and protect bundled macOS engines from npm replacement; repeated shell bootstrap reads the actual installed version. Android updates are unchanged.

- Name the local connection in session details (terminal and browser) with its model, runtime and endpoint, and record the local runtime version, model digest and quantization in usage records where the runtime exposes them.

- Manage local models from both dashboards. **Tools → Local models** (`L` on the terminal Tools page; a card on the browser Tools page) offers **Add local models** before any runtime exists, with the engine host's discovery, an editable model recommendation and explicit consent. Setup, downloads and service actions run in the engine in the background, with progress and cancellation, while hosted work continues. Each runtime shows its service, endpoint and locality, models (local or cloud, size, quantization, loaded), dependent connections and the supported download, load, unload, removal, start, stop and restart actions. Removing a model or stopping a service names the shared engine-host scope and asks first. The Tools tiles count local runtimes and show a running local operation, and the add/modify forms offer `INFERENCE_RUNTIME` and credential-free (`NONE`) connections for advanced edits.

- Migrate existing projects to 0.119.0-104 without changing their tools: the local inference fields are additive, so records, authentication, native logins, disabled tools, names, order and MODEL stay as they are, and no runtime, model or local-only policy is added. A harness with `baseUrl: LOCAL` but no runtime is kept and reported with the command that binds it. Router's chat routing also labels local offers and names models that a local runtime serves from the cloud.

- Choose **Local models** in `ptbk init`, alone or with other harnesses (`--harness local-models`, optionally `--local-runtime`, `--local-model` and `--local-endpoint`). It runs the same local setup as `ptbk tool setup-local` before the final confirmation, installs the Codex CLI when it is missing without selecting its hosted subscription route, and passes the prepared local route to the real check and to project naming. Router then starts with a concrete `runtime=local` MODEL, so a local-only project needs no cloud credentials. Host prerequisites (an installed runtime, downloaded models) stay on this computer if init is cancelled; project files are still written only on confirmation.

- Add local models without editing `ptbk.json`: `ptbk tool setup-local` discovers memory, GPU, free disk, installed runtimes and harnesses, recommends a verified model that fits (an already downloaded one first), installs a missing Ollama with your consent, starts it, downloads the model with progress, and checks the connection with a real answer, a scratch file, an enforced read-only turn and a continued session through the exact local route. A model that answers but cannot use tools, or a connection that cannot keep a read-only turn from writing, fails the setup with that cause and nothing is saved; `--quick` checks only the answer and says what remains unverified. It then saves the runtime and the credential-free connection together in one commit, reusing existing records on a repeated run, and never changes existing logins, routes or agent MODEL requirements. Noninteractive use takes `--runtime`, `--model`, `--harness`, `--endpoint`, `--yes` and `--json`. `ptbk tool runtime <name> status|models|download|load|unload|remove-model|start|stop|restart` inspects and maintains the shared service on this computer without a project commit: maintenance is serialized with other Promptbook engines, refuses while Promptbook work uses the service or model, deleting weights needs `--yes`, and a service Promptbook did not start is never stopped by it. `update` and `uninstall` show the manual steps. The same setup and runtime operations are available to the dashboard through the engine (`POST /api/local-models`), with progress in the tools view. `ptbk tool add`/`modify` accept `INFERENCE_RUNTIME`, `--endpoint`, `--inference-runtime` and `--authentication NONE`.

- Run agents on local models. A new `INFERENCE_RUNTIME` tool (Ollama, or an existing LM Studio) describes a service on the engine host, and a harness connection with `authentication: NONE`, `baseUrl: LOCAL` and `inferenceRuntime: <runtime>` uses it without any credential. OpenAI Codex reaches it through its own provider for that one invocation (`-c model_provider="ptbk_local"`, never `--oss` or `ollama launch`), so the global Codex login, provider and model stay untouched and no ambient API key is sent. Claude Code can use Ollama 0.14 or newer the same way. Readiness, the model catalog and the route come from the runtime: a model listed by the hosted catalog is never required locally and a local model is never rejected by the hosted catalog. `runtime=local` in MODEL is a hard requirement. Ollama's `-cloud` models and services that are not on the engine host never satisfy it, a stopped service or a model that is not downloaded yet waits with the exact next command, and there is never a hosted fallback. Usage of verified local execution is classified as `local`. A harness session resumes only on its exact runtime, endpoint and model digest; anything else starts a replacement that names the changed binding. A runtime's consumers are recorded host-wide, so other projects and Promptbook installations see who is using the same service, and maintenance of one service is serialized across engines. An older `baseUrl: LOCAL` without a runtime is kept but reported as unusable with the command that binds it.

- Specification only: define Local models as `INFERENCE_RUNTIME` resources with shared host installations/model stores, isolated credential-free harness connections and connection-scoped catalogs. Preserve simultaneous subscription/API routes; describe verified locality, shared capacity and maintenance ownership without implementing them.

- Specification only: extend MODEL/Router, TEAM, session recovery and usage rules for mixed local/hosted execution. Keep hard local restrictions, independent catalogs and session bindings, and release safe local inference capacity for nested consultations.

- Specification only: add one Local models init/later-management journey, starting with automatic Ollama/Codex and existing LM Studio connections. Define hardware-aware recommendations, recoverable downloads, cloud-free bootstrap, shared-scope maintenance and LM01–LM14 acceptance scenarios; runtime code and release versions are unchanged.

- Separate website-owned advisory license coverage from engine security and execution. Add content-free local commercial usage diagnostics without changing the signed heartbeat v1 contract; unknown controlling-user usage stays unknown. Document account handoff, heterogeneous grants and community-seat separation.

- Keep active desktop interruption polling alive until the requested operation settles, including on Node 22. Retry transient Windows sharing failures while reading coordination tickets without ever treating an unreadable owner as absent; persistent failures remain closed.

- Release a failed native desktop episode after verified input cleanup, including missing-permission and unsupported-helper failures, so another project can continue. Treat dispatched input failures as potentially partial effects and require a fresh observation before retrying.

- Add engine-owned Computer Control for the primary Windows or Apple Silicon macOS desktop, independent of Electron: native input/screenshots, provider-neutral MCP tools, visible human-priority controls, cross-project coordination and an authenticated owner desktop viewer. Existing projects acquire the default tool once through the 0.119.0-97 migration; deliberate disable/removal is retained and immediately revokes native access.

- Keep native desktop observations live-only by default, with optional bounded local screenshot recording. Default browser recording off, keep opted-in browser media outside Git, and strip browser/desktop tool payloads and images before persistent trace rendering. Shared Wallet and human-tab boundaries prevent whole-desktop access bypassing protected browser work. Existing history is not automatically rewritten.

- Render the macOS menu-bar icon as a monochrome native template, with Retina resolution. The system keeps it visible on dark and light menu bars, independently of the desktop app's selected theme.

- Verify the Ubuntu installer boot smoke test from the restored service state and manual pause, replacing an outdated message match. Deliberately stopped work must restore paused without starting any task.

- Show the one-time owner setup link and QR automatically after attended pairing or startup, opening it only on a local desktop. Support --no-open and PTBK_NO_OPEN, retain explicit JSON output, and keep all secrets out of background logs.

- Load the signed App UI trust policy from a bounded, strict local file before startup. Refuse staging trust in production, preserve production service settings across restarts, and keep the plain page when no policy is configured. Add release-build conformance coverage (ENG-116).

- Refresh the bundled App platform contracts and provenance to app/main 8188677eb7c6, including staging release trust policies.

- The Wallet no longer reports a sign-in as successful while the page it led to is still loading. A page that refreshes itself while it waits for an approval on another device could be scanned between two loads, find no field and no approval request, and so be taken for a signed-in session. A submitted login, sign-in question or one-time code now waits until the resulting page shows content before deciding.

- The desktop voice check waits until the dashboard it opened has rendered before switching to Chats. A reload of the still-navigating dashboard was aborted (`net::ERR_ABORTED`), which made the macOS publish of the DMG flaky.

- A failed engine self-update now shows its scheduled automatic recheck as soon as the failure is recorded. Before this, a status read in the moment before the installation lock was released showed the recorded failure with a stale "Installing…" reason and the `failed` phase instead of `recovering`, also in the task inventory, which made the macOS self-update check flaky.

- Fix the desktop end-to-end checks that blocked publishing on Windows and macOS. On Windows, the app folder was passed with a trailing backslash. Playwright quotes each argument for `cmd.exe`, so that backslash escaped the closing quote and scrambled every argument after it, including the profile and `--project`. The workspace check then never launched, and this is also why Playwright could not attach to Electron on a local Windows machine. The Electron clients now also close inside each test, before the fixture removes the folder that holds their profile. Removing it under a running client never finished on Windows, past the test's own timeout, and this was the undiagnosed hang of the desktop voice check, which now runs on Windows again. On macOS, the workspace check now types Monaco's ⌘ shortcuts (save, document end, undo/redo) instead of Ctrl. The Copilot device-code onboarding check gives each of its steps (the device code, the terminal fallback and the private terminal) 20 seconds instead of 5–8 on a busy runner.

- Open project pages and documents as tabs in the Windows and macOS app. The project overview is the empty workspace. A single click in Files opens the window's one reusable **Preview**, and previewing another file replaces it. **Edit**, **Edit Book**, double-click and **Keep Open** keep a preview open as a regular tab. Pinned tabs stay at the left and survive **Close Others** and **Close Unpinned Tabs**. Opening a document that is already open focuses its tab, also in another window of the same project. Each tab's actions menu offers **Move to New Window** and **Move to Main Window**, and a document tab can be dragged out of the window or onto another window's tab strip. The moved document keeps its unsaved draft, cursor, scroll and undo/redo history. The source window keeps the tab until the target confirms, so a failed move leaves it usable.
  Text files and Books are edited in Monaco, also for read-only previews. Monaco uses the same Book language logic as the VS Code extension: tokens, diagnostics, commitment completions, folding, hover and highlighted occurrences of a reference. Ctrl/⌘+click on a reference opens the referenced Book in the workspace. The logic now lives in `src/book/editor-language.ts`, and a shared test compares both editors on Unicode, CRLF and long Books. Saves keep the existing engine operations with revision and ownership checks. A Book keeps Ctrl/⌘+S and its scoped commit, and a text file keeps its batched commit. A file's BOM and line endings are preserved. On a conflict, the current source is shown beside your draft until you choose **Use current source** or **Save my draft over it**.
  After a restart, windows reopen in place with their regular and pinned tabs and editor positions. Unsaved drafts are restored with the revision they were based on, so saving still checks the current source first. Previews are not kept. Drafts of a closed window are offered again the next time its project opens. CLI sessions that were open are listed with an explicit **Reopen**. The app serves Monaco to the dashboard over a private scheme and extends only that dashboard's Content-Security-Policy for it. The dashboard's only new capability is a narrow preload for its own workspace. The standalone browser and older desktop apps keep the modal editors.

- Saving a desktop text file while its earlier save is being committed now waits for that commit, then starts the file's next batch. Before this, the in-flight commit could treat the newer save as an external edit and block it as "changed after it was saved", or commit the newer text under the earlier save. A commit now verifies its paths under the same lock as saves and deletions.

- Deleting a desktop file while its import or save is being committed now waits for that commit, then removes the file in its own commit. Before this, the in-flight commit blocked the deleted file as "changed after it was saved".

- Start realtime voice from the open chat. **Start voice chat** now sits beside the composer, also in a new chat before its first message. In the terminal dashboard and `ptbk chat`, Ctrl+G is shown on the composer itself. Starting voice in a new chat prepares its ordinary Book without a message or reply. Voice start and the first typed send share one creation, so concurrent clicks and retries never make a second chat or a second copy of the message. The first message may be spoken. The same composer keeps sending text during the call.
  Spoken user and agent messages get a visible **Voice** indicator from their CHAT MESSAGE AUDIO binding, including while the recording finalizes. The indicator also shows the actual capture state: interrupted, incomplete or unavailable. The graphical chat replays recorded segments through a read-only endpoint, and replay never resends anything. Typed messages keep their ordinary presentation.
  In the Windows/macOS app, the call's state, captions, microphone/sound mute and **End voice chat** are in the owning chat, and its media view sits directly below. The feature bar has no voice picker or voice tab anymore. The unprivileged dashboard hands voice intents to its own shell as a refused popup that carries a per-view token, and the call stays bound to the chat that started it. Leaving that chat view, reopening the dashboard or closing the window ends the call; the chat and its work continue. Unsupported harnesses and incomplete setup show the shared guidance in the chat.

- Use the desktop app's Files page to edit and manage project files through the engine. Shift and Ctrl/⌘ select files for bulk operations without opening them. **Import files…**, **Import folder…** and drag-and-drop import files and complete folders while the sources stay in place, and you can copy or delete the selection. Colliding, rejected or deleted items get one review. Double-clicking a text file or choosing **Edit** opens a text editor that saves with Ctrl/⌘+S. On a conflict, it shows your kept draft beside the current source until you reconcile explicitly. A **Persistence** panel shows Saved · Pending commit, blocked, failed and interrupted batches with **Commit now** and **Dismiss**. Deleting a file whose import is still pending replaces that pending change instead of leaving it blocked. Desktop History shows **Current Changes** above the graph, the upstream state and a picker for adding local branches. The terminal and the deprecated standalone browser keep the read-only Files and current-branch History.

- Add engine-owned desktop Files operations to the local API. Ordinary text files are saved against the revision the editor opened, never over a file an active task owns. A stale revision returns the current source for reconciliation, and an unchanged save creates no commit. Imports, copies within the project and deletions are preflighted as a whole before anything is written. The preflight checks canonical targets, links and junctions that lead out, case-insensitive name collisions, hidden descendants, and protected paths: the project root, entity roots, configuration, `report.book`, `.git`, `.ptbk` and secrets. One review offers **Keep Both** (the default), **Skip** or **Replace**, and a collision-free import needs no dialog. Agent, task and chat Books are removed only through their own controls, and a deletion is always confirmed with its scope.
  Accepted changes are saved at once and committed in scoped batches with an `Operation-Source: Promptbook Desktop` trailer, for example `ptbk: Import 12 files into docs/assets`. Repeated saves of one file, or successive imports into one folder from the same Files view, share a commit after 15 seconds of quiet, at the latest 60 seconds after the first change. An import still writing flushes at its safe completion, and a deletion is its own commit at once. Before committing, the accepted content is verified. A path that changed afterwards or that a task now owns is blocked with its cause and left in the working tree, never staged as the accepted version. A journal in `.ptbk/state` lets an interrupted import list its applied items and wait for review instead of being replayed or committed as complete. **Commit now** flushes early; batches commit during Pause and at a graceful stop, and before Git integration touches their files.
- Show **Current Changes** and a branch scope in desktop History. The engine reports staged, unstaged, untracked and conflicted paths from the live working tree and index. A pending desktop commit, an engine save or task ownership is annotated only where the engine can verify it, and protected paths are only counted. The graph can include the current branch's configured upstream from local refs, with a missing upstream or detached HEAD shown as such, plus other locally known branches. Only existing local ref names reach Git. The terminal History still defaults to the current branch, and browsing never fetches, checks out or writes Git.

- Suspend periodic Git synchronization and its timer-driven retries while the engine is `pausing` or paused. **Synchronize now** still runs, and an operation that actually commits (a due chat batch, a manual Book save, a tool change) still fetches before and publishes after its commit, under the usual backoff. Read-only actions and no-op saves start no remote work. The panel shows the suspension instead of a next attempt, and the periodic cycle that came due during Pause runs once when the engine is running again.

- Specify the read-only desktop History graph and current changes, including current branch plus upstream, optional local branches and verified working-tree provenance.

- Specify engine-owned desktop Files imports, bulk operations and scoped Git batches, including the 15-second quiet period and 60-second cap. Manual saves and local commits continue during task Pause. Specify that Pause suspends periodic Git synchronization and retries, while allowing manual synchronization and synchronization around actual commits with autosync enabled.

- Specify the shared Windows and macOS desktop workspace, including preview/regular/pinned tabs, document window moves and restoration, the Wallet recovery modal, and Monaco backed by the shared Book language logic.

- Mark the standalone browser dashboard as deprecated in favor of the Promptbook App connector. The notice is scoped to direct browser access.

- Retain redacted browser startup diagnostics in every native Wallet fixture instead of letting a failed browser open become a later login assertion. Include real device-approval sign-in in the Windows and macOS browser checks.

- Select the newest Debian package revision from the signed Termux index when building Android, regardless of index order. Retained older Node builds can otherwise require an ICU version no longer supplied by the index. Verify both index orders and native Debian version comparisons before release.

- Retry a transient native `git status` read up to three times before failing task persistence. Keep the original cause for a persistent failure, preserve staged and untracked work, and never retry mutations, commit hooks or signing through this read-recovery path.

- Include the engine's redacted diagnostic cause in failed integration-test output before removing its temporary project, so a transient Git or OS error is reported instead of only the later polling timeout.

- Give browser startup one bounded recovery budget so a slow first launch can finish instead of being killed every 30 seconds. Accept the browser's local DevTools announcement when its port file is delayed, wait for discovery to be ready, and stop the owned child on failed startup. Record its identity after process creation so a slow spawn does not prevent cleanup. Retain redacted failure diagnostics. Report browser-open failures directly in the Wallet one-time-code regression and reject blank-page origins instead of inventing `https://null`. Run the real browser and Wallet regressions on Windows and macOS with Node 22 and 24 in CI.

- Keep the live-tool release regression's task running until its browser addition and in-use harness change finish. Replace the fixed nine-second race with a bounded fixture barrier on Windows and macOS, while retaining the checks that the same task sees the new browser and the tool changes stay in separate commits.
- Keep the engine host awake for unattended work. Each project now has a host-local **Keep awake** choice: Off (the default), a two-hour session with an absolute end, or Always on external power. It is stored next to the known-project registry, keyed by the OS user and canonical project directory, and stays outside the project and Git. A clone elsewhere or another host starts Off. The engine owns its OS request, with zero clients and without Electron. It holds the request while running on external power, through waits and an empty queue. It keeps the request until a Pause or Stop completes, and releases it at once on battery, at expiry, when turned off or on force stop. Every change is serialized with lifecycle and power events, and a request that the OS confirms after being revoked is released again. On macOS the request is a `caffeinate -i -w <engine PID>` idle assertion, verified in `pmset -g assertions`. On Windows it is a `PowerRequestSystemRequired` request through `PowerSetRequest`. On Linux it is a `systemd-inhibit` inhibitor, verified in logind's list. Each request ends with its process, so a crash or SIGKILL leaves nothing behind. A restart or update carries held protection to the replacement through bounded carriers, at most five minutes, and an automatic update waits when closed-lid protection could not be carried.
  The **System → Power** section of the terminal dashboard (K cycles the mode, L toggles the closed lid), the browser dashboard and the desktop app, and `ptbk keep-awake [off|limited|always] [--closed-lid]` all use one engine operation and status. They show the saved choice apart from the observed protection, the power source, idle sleep and the lid separately, why protection is inactive (Paused, Waiting for external power, Local approval required, Unsupported or an adapter failure) and when the project last did task or chat work. Opening a page never acquires anything. The global dashboard and the desktop overview mark projects whose engines keep the computer awake. On a MacBook, closed-lid operation without an external display uses a root helper that holds `pmset disablesleep` only while an engine needs it. `ptbk keep-awake --install-helper` installs it after explaining it, with administrator approval in a local terminal; the desktop app runs the same command from **Promptbook → Keep Awake with the Lid Closed…**. The previous setting is restored when the last hold ends, also after a crash or at boot, and a setting you made yourself is never turned off. Closed-lid operation is not yet validated on physical hardware, and the System page says so. `node scripts/keep-awake-hardware-check.mjs record` records heartbeats, the lid, the power source and `SleepDisabled` during a physical closed-lid test. Its report lists gaps and the system's sleep log, and names the model and macOS entry to add to the validated list.

- Pair and unpair a running project from the local terminal dashboard, desktop dashboard or CLI, through the same engine operations.
- Measure an attention owner's next relevance check from the check itself, not from the end of a slow assessment, so its waits grow by the policy alone. This also fixes the flaky test that stopped the 0.119.0-76 publish.
- Follow the App's link URL contract (webgptorg/app 2026-11-06). `ptbk connect --link` takes the whole link URL from the App, `https://app.ptbk.io/link#<code>`, through the contract's own `parseLinkArgument`, and a bare code still works. It prints the App's address before anything is sent, also with `--json` (on stderr), and when a pending initialization pairs. A refused link names the rule it broke (for example "must have the path /link"), never the link itself. A `PTBK_DASHBOARD_URL` that names another App is refused, naming both addresses. Link codes now live 30 days in the App; registration retries still stop after about 30 minutes. The vendored App contract is regenerated from webgptorg/app 309a412, and `scripts/vendor-app-platform.mjs` works on Windows and keeps the hand-written `app-platform.d.ts`. Checked end to end against the App's own dashboard and relay from that commit, run locally: passkey sign-up, the link URL, an accepted signed heartbeat, the tunnel ("Reachable through 1 relay"), the owner passkey on the engine's own address and a chat reply, all through the relay.

- Keep JSON stdout separate from stderr diagnostics in engine self-update tests, so Node.js warnings cannot break `npm version prerelease`. Cover status and task-list reads with a runtime warning across an update and restart.
- Brand the macOS installer for Apple Silicon and Intel with the Promptbook wordmark, the homepage robot, and a clearer drag-to-Applications layout with a Retina background.

- Retry transient status-client failures while lifecycle tests wait for an externally terminated engine to stop; report the last CLI error if the bounded poll expires.

- Stabilize the manual-pause crash regression by waiting for active work and Git persistence to settle before the simulated crash. Keep the queued-work recovery assertions and include the CLI error if restart fails.
- Report browser action failures directly in the Wallet sign-up regression, instead of continuing on a blank page and reporting a misleading missing-form error.
- Isolate the draft Wallet browser regression's temporary profiles, so profiles belonging to other test processes are not reported as cleanup failures.
- Wait for the requested browser document's frame and loader when opening a page. A new tab's initial blank-page load can no longer make the browser return before the requested sign-up or login form is loaded.

- Restore `npm run prerelease` as an entry point for the checked, tagged release pipeline, and document the GitHub Actions organization policy required for publishing all release artifacts.
- Check the real headless browser's configured window and actual screenshot viewport separately, so native window borders do not incorrectly block prereleases on Windows.
- Update the dashboard regression check for the current App pairing URL instructions.
- Allow bounded native browser startup under full-suite load in the tab-control integration check, while retaining its four-minute scenario limit.

- Start and pair a Promptbook engine before creating its project. Continue setup through App, the global Dashboard or CLI, with durable drafts, file uploads and native Codex sign-in. The Ubuntu bootstrap accepts the pairing URL and the normal agenda inherits the same engine identity and passkeys.
  On Windows and macOS, **Set up with App** opens the same setup and resume wizard in the desktop terminal.

- Offer device-code sign-in for Codex and GitHub Copilot, and explicit provider key setup for Gemini CLI, Qwen Code and OpenCode during engine-first initialization. Every harness can fall back to its own terminal in the browser, desktop and CLI. Claude Code uses that terminal for subscription sign-in under Anthropic's terms.

- Connect each project to the [Promptbook App](https://github.com/webgptorg/app) as one App engine, replacing the former Connection page that only showed the local loopback address. `ptbk connect --link <code>` (or `PTBK_LINK_CODE`) creates the project's own Ed25519 engine identity in the ignored `.ptbk/app/` (a private directory and key file that are refused when loosened, symlinked or damaged, never regenerated). It registers the identity with a signed request, checks that the answer matches the key, and stores the link. The link code is sent once and never printed or stored. While linked, the engine sends a signed heartbeat every minute and keeps one outbound tunnel per relay. The tunnel uses the contract's handshake with downgrade checks, flow-controlled frames, pings, close codes and jittered reconnects. A tunnel replaced by another copy of the key stops dialling and raises attention. Browser streams are refused until the engine terminates browser TLS itself, so opening the project from the App is not available yet. `ptbk connect` shows the App connection (`--json` as data), and `ptbk disconnect` forgets the link while keeping the identity. The App tile and page in the terminal and web dashboards, the status view and init's summary show the state, engine ID and fingerprint to compare with the App, the address, relays and exactly what the heartbeat reports. The loopback API remains the private transport of the desktop app and other local clients (`localApi` in the snapshot). Git synchronization is unchanged. `PTBK_DASHBOARD_URL`, `PTBK_ENGINE_DOMAIN` and `PTBK_RELAYS` select another App for development; `HTTPS_PROXY`/`NO_PROXY` and `NODE_EXTRA_CA_CERTS` apply, and `NODE_TLS_REJECT_UNAUTHORIZED=0` is refused. The implementation is checked against the App contract's golden vectors and a fake App and relay.

- Open projects from the Promptbook App. Each linked engine now ends browser TLS itself on its own address, inside the relay tunnel. A ClientHello router sends each stream to the engine's TLS 1.3 origin or to the ACME TLS-ALPN-01 responder. The certificate comes from Let's Encrypt through the relay, with its own ACME account key, and renews automatically. The origin is a passkey gateway: the first owner registers a passkey with `ptbk connect --setup-link`, a one-time link valid for 30 minutes that is printed only in an interactive terminal (or as `--json`) once the address works, and never logged. `ptbk connect --reset-owner` ends every passkey and session and prints a new link. Sessions are server-side, sensitive actions ask for a fresh passkey, cross-site requests are refused, and every response carries the App's security headers and CSP. Behind the gateway the engine serves the App's engine API v1 over the project itself: the engine, members, passkeys, sessions, settings and the security panel, agents from the project's Books (new agents are validated Books committed to the agents folder; core and system agents cannot be deleted), folders and visibility, and `CHAT` threads with real authors, idempotent sends and resumable streamed replies. The UI loader installs only App UI releases that are signed, built by the App's release workflow (Sigstore provenance with a transparency log entry), unrevoked, newer and past their release delay, and it checks every file. It serves the active bundle with a SPA fallback, keeps the previous one, and withdraws a revoked bundle at once. `PTBK_UPDATE_POLICY` and `PTBK_PINNED_VERSION` select auto, manual or pinned updates. Until the App publishes its production trust policy, a release build serves the engine's own plain page there. The App and dashboard pages now say what opening from the App still waits for: a relay, the certificate or an owner passkey. `npm run build:conformance` writes a separate conformance build for the App's conformance suite; a release build refuses its trust file and names the variable. The suites pass with no failures: registration, heartbeat (at the real 60-second cadence too), tunnel, engine API and UI loader. The only skips are capabilities that are not advertised yet and team access, which needs heartbeat v2.

- Present live tab control and voice directly in the Windows and macOS desktop app. The CLI controller runs the same viewer and voice relays as the terminal, but their page loads into a sandboxed view of the window from a private scheme. There is no temporary server, link or external browser. The view has its own in-memory session, a restrictive content security policy and a narrow message bridge. Only the live view's own main frame is accepted, and its only permissions are the microphone for voice and the clipboard for the tab viewer. A bar above the dashboard switches views. It also keeps the trusted controls outside the page: taking control of a chosen or new tab, **Sign in manually** for pending Wallet requests, **Return control to agent**, **End use**, Wallet's Yes/No save offer, and starting, muting and ending voice. Voice runs in a strip below the dashboard, so the chat stays usable while speaking. Closing a view or window ends its voice call, but only detaches a tab viewer.

- Show live tab control in the project web dashboard as shared state. Wallet requests show their manual sign-in: tab ownership, whether a viewer is open, a detected sign-in and a pending save offer. Browser details show which tabs a user controls and that they await the handoff. The viewer and its choices stay in the terminal or desktop app.

- Present live tab control in the terminal dashboard. **6** on a browser's tool page takes control of a chosen or new tab, and **B** on a focused Wallet request signs in manually. The tab viewer opens in the system browser from its own temporary feature server in the CLI, even with `--no-server`. The viewer has a trusted toolbar with the actual address, Back, Forward, Reload, a menu for shortcuts the viewer's browser would intercept, and explicit Copy and Paste. The stream sits below the toolbar. **Return control to agent** (H), reopening the viewer (V), ending use (E) and Wallet's **Y**/**N** save choice stay in the dashboard. The dashboard shows who controls each tab and that it awaits the handoff, separately from the request's sign-in state.

- Let the user take live control of one tab of a project browser, headless or headful. The tab is reserved before anything is shown, in a reservation every engine sharing the browser profile honors. Agent tools, inspection, DevTools access and recordings stay away from it, its task continues in another tab, and the recording shows the user-controlled interval as a labelled gap. The engine streams the tab and delivers mouse, keyboard, touch, drag, clipboard and toolbar navigation to it in order. Closing the viewer only detaches it. **Return control to agent** clears password, code and card fields first, then releases the tab, and the task that worked in it is told to recheck it. A lost tab or browser, ending use and engine stop never hand it back.
- Add **Sign in manually** for a pending Wallet request in the same browser profile. If the request is settled another way meanwhile, every client shows a nonblocking note, and the tab stays with the user until it is returned. When the sign-in to the requested service is seen, Wallet offers **Save to Wallet?** or **Update password in Wallet?** for the credential submitted on the site. Saving checks duplicates and revisions, marks the record verified by that sign-in and does not settle the request. After the handoff, only a revalidated sign-in to the requested service and account completes the request, and the waiting work resumes knowing that the owner signed in.

- Serve realtime voice's media page from a temporary feature server owned by the terminal process instead of the engine. It uses a free loopback port and a single-use invitation in the URL fragment, which only the page's authenticated handshake redeems, so previews and prefetches cannot. Host and origin are checked, one page owns the media, and a reload of the same tab can recover through its session grant. Unused links expire, and closing the page releases the port. The engine keeps one call controller with a scoped media grant for the controlling client only, and the terminal shows **Waiting for browser** until the page attaches. Voice works with the project HTTP server disabled.
- Ship a signed ARM64 Android preview alongside the desktop installers. It bundles Reborn, Node.js, Git and Gemini CLI, runs the local project in a foreground service, and reuses the project dashboard behind an app-only bootstrap credential.


- Polish the shared Windows and macOS desktop UI with system, sun and moon appearance controls, resizable panels, project status and attention dots, and a conversation layout with a separate reply area. Bundle the official Inter and Outfit fonts for offline use.

- Keep the Windows installer focused on software and components. First-project setup, including the project name and location, runs inside the same desktop app on Windows and macOS.

- Specify live browser tab control in either browser mode, explicit user handoff and optional Wallet password saving after manual sign-in. Define temporary CLI feature servers for tab control and voice, direct presentation in the Windows/macOS app and user priority during a takeover.

- Write task completion, rollback and dependency updates atomically, and defer completion notifications until the active run releases its source. A concurrent queue scan can no longer turn a finishing task into a false removal notification or announce completion before its checks and commit settle. Cover both existing ownership and a claim made during the scan.

- Keep automatic recovery and other internal retries eligible to wake the scheduler when their deadline passes during evaluation. This prevents a ten-minute idle delay that intermittently blocked Windows release validation; add deterministic coverage for overdue and future retries, including when later task work is scheduled.

- Disable automatic Vercel deployments from Reborn for the retired Coder landing page, Playground and Utils apps. Their former app directories contain only the Git deployment opt-out for the legacy projects. Remove the obsolete VS Code launch commands.

- Disable electron-builder's inferred updater publishing while packaging desktop installers. A release GitHub token must not make DMG creation generate update metadata for an absent update feed; the workflow publishes and verifies the installers itself. Exercise this token-bearing environment in desktop regression tests and native macOS validation.

- Fix Windows release validation of recorded chat audio by checking the actual Git commit's portable paths. Keep the assertion that the recording and its message binding are committed together, and exercise escaping audio and Files paths through directory junctions without requiring elevated Windows symlink privileges.

- Bring the Promptbook wordmark and ink-blue palette to the desktop controller. Its project dashboard uses clickable, keyboard-accessible tiles in a scrollable grid with room for their summaries.

- Follow the system appearance in the desktop app by default and remember a light or dark override across windows and restarts.

- Use Inter Medium for `prompt` and Inter Bold for `book` in the README and desktop controller. Add the lowercase `ptbk` lockup and the isometric homepage robot to the shared brand assets.

- Adopt deep ink blue (#17386C) for the README logo and the symbol used in desktop packaging.

- Ship the shared Electron desktop client for Apple Silicon and Intel Macs as versioned DMGs with a bundled CLI, Node.js and npm. Check both installers on native runners and publish them with verified checksums alongside the Windows installer.

- Match the README wordmark to the Promptbook brand kit. The vector cube’s vertical edge now matches the cap height of the lettering.

## Realtime voice chat

- Add an optional realtime voice capability to the harness plugin contract. Availability is inspected without opening a paid call, and the contract defines a session start, context supply and end. Normalized transcript, usage, error and closure events carry no provider protocol. OpenAI Codex with a native ChatGPT login is the first implementation. Every other adapter returns the shared *not implemented* result and never a fake session.
- Codex voice checks the installed release's realtime interface and the ChatGPT account (`codex app-server`). With a ChatGPT login, this release accepts only realtime v3 calls over WebRTC: its websocket transport requires API-key auth. So the voice page owns the WebRTC connection, and the engine negotiates its offer through the native app server; provider credentials never reach the page. There is no API billing fallback. Missing installations, old releases, API-key logins, sign-out and refused entitlement each get their own remedy.
- Press **Ctrl+G** in the terminal chat, in the dashboard or in `ptbk chat`, to start voice in that same Chat Book. **Ctrl+N** and **Ctrl+X** mute the microphone and the sound, and Ctrl+G ends the call. The chat shows the actual call state, provisional captions and recording problems; typing, drafts and task cards stay available. Over SSH, voice is refused with an explanation.
- Each call gets its own loopback media page, independent of the web dashboard and its HTTP API. It is protected by a private call token, the exact origin and a strict CSP. The page shows an orb, the call state and captions, plus an activation button when the browser needs one; it has no composer and no project controls. One page owns the media: a duplicate tab is refused, and a reload reattaches to the same call by replacing its provider session.
- The provider session speaks for the chat's agent. Its backing Codex thread is read-only and ephemeral, gets the agent's effective instructions and the conversation so far, and uses the chat's own ptbk tools: tasks, task control, invitations and TEAM consultations. Finalized utterances become ordinary messages by their real speakers. Speech the voice path accepted natively is never answered again by a text reply, also after a restart. Messages typed during the call reach the voice session once, as quiet context.
- Both sides are recorded as bounded WAV segments and bound with `CHAT MESSAGE AUDIO` (complete or interrupted). They are committed with the chat. Speech without a transcript is kept aside and never bound to invented words.
- A call ends, releasing its provider session, media and bridge in bounded time, when it is ended from the terminal, its page closes, the controlling terminal stops renewing its lease, the provider is lost, or the engine stops. The chat and its independent work continue. Voice works during Pause like text chat. Backing usage and the call duration are recorded under the chat.

## Agent-owned attention and automatic request resolution

- Every outstanding request for the user now has one responsible owner: the agent that asked. Fixer owns system-originated requests (health, harnesses, tools, sync, setup and Wallet requests without an initiating agent), and requests whose author no longer exists move to Fixer durably. The original message keeps its author. Domain attention, chat detail and Wallet pending actions expose the owner.
- The engine supervises whether each request is still needed. Deterministic domain truth runs first, without a model and even during Pause; for example, every linked task was cancelled or retired. After that comes a progressive owner relevance check, from about one minute up to one week. It coalesces an owner's related requests into one read-only assessment, runs paid inference only when evidence changed since asking or the last check, never runs automatic agent checks while paused, and reports an honest *unavailable* state when no usable harness exists.
- Withdrawing a request never edits or deletes history. The wait is retired once, the owner joins the chat when needed and appends one passive explanation that does not ping the user again, and other requests in the chat keep waiting. When the last one clears, the chat returns to its ordinary status. Racing checks, retries and restarts withdraw once, and an interrupted explanation is completed on the next start.
- Terminal and browser chats show which message waits for the user, who is responsible and when it is next checked. Agents learn the ownership rules in their instructions. Chat detail now also passes recorded message audio through to clients.

## Progressive waiting and retry scheduling

- Add one engine-owned progressive-waiting (exponential backoff) policy with domain bounds. Attention relevance checks start around one minute and may reach one week. Task, chat-reply and brief rechecks, Git synchronization, update recovery, browser relaunch, the tools wait, setup blockers and a failing pre-work check all use it instead of their own timer arithmetic. Known resets and deadlines take precedence, and repeated equivalent failures wait longest.
- Waiting for tools, a configuration/workspace blocker or a failing pre-work check no longer polls every 2–5 minutes forever. The interval grows while the condition is unchanged; an early wake-up keeps the scheduled time, and changed conditions restart a short interval.
- Git synchronization now persists its failure backoff. A restart continues the same schedule instead of retrying at the fastest cadence, and boundary triggers keep coalescing into it. Restored chat-reply rechecks reconcile clock changes and long downtime into at most one due check.

## Recorded chat utterances

- Parse `CHAT MESSAGE AUDIO` as one multiword commitment that binds recorded speech to the exact preceding `CHAT MESSAGE`, in order, with optional shared call timing and `complete`/`interrupted`/`incomplete` status. Orphan bindings, malformed JSON, invalid timing and unsafe or escaping paths are diagnosed; the message text stays intact.
- Store finalized user/agent recordings as project chat assets (`chats/_assets/<chat>/<message>/audio-<segment>.<ext>`) and append their bindings to the originating message's group, even after later replies. The recording is committed with its binding by default. Replayed segments are not bound twice. Git-ignored recordings are reported as an incomplete archive instead of being force-added.
- Show **audio available**, interrupted or incomplete on the message in terminal and browser chats, separately from attachments. The transcript enters agent context once, marked as spoken.

## Specification: local realtime voice chat

- Specify full-duplex voice in the same Chat Book from dashboard/standalone terminal chat, with terminal controls and a call-owned minimal browser audio/visualization/caption page independent of the project web dashboard/HTTP server and desktop app.
- Extend the common harness/session contract with voice operations and truthful per-instance readiness: native Codex/ChatGPT first, explicit unsupported adapters elsewhere, actionable shared setup and no silent API billing fallback. Preserve one dispatch path, task-control authority, Pause/Stop, interruption semantics and media/recovery acceptance. This change updates specifications only.

## Specification: recorded chat utterances

- Define `CHAT MESSAGE AUDIO` as an equivalent voice representation of one attributed message, with project-relative assets, optional shared call timing and explicit incomplete/interrupted capture. Preserve transcript/audio as one utterance rather than duplicate requests or supplemental attachments.
- Require default scoped Git persistence of finalized user/agent audio with its Book bindings, independently of optional task traces. Document source association, delayed finalization, playback fidelity and recovery acceptance; implementation is unchanged.

## CI checks

- Apply the macOS test app's ad-hoc signature in pull request builds so both DMG checks can verify and launch it.
- Compare dashboard focus styles against the same observed snapshot, so crossing a real minute cannot fail the unchanged geometry/content assertions through an unrelated header clock update.

## Contribution instructions

- Remove the blanket prohibition on committing changes from `AGENTS.md`.

## Windows installer preparation

- Resolve and create the per-user Start menu known folder before writing CLI shortcuts, including fresh and redirected Windows profiles whose Programs directory does not exist yet. Preserve literal Unicode and bracket paths and reuse the same shortcuts on repeated setup.

- Repair the known npm-generated ptbk command launcher's unquoted directory assignment before verification and handoff, so Unicode installation prefixes containing ampersands remain literal paths. Keep custom launchers unchanged and exercise the generated launcher in Windows PowerShell 5.1 and PowerShell 7.

- Resolve blocked default project locations automatically: preserve legacy files such as `<home>/ptbk`, show `<home>/ptbk-projects` (or the next available numbered sibling), and use the same fallback in ordinary CLI project setup. Keep explicitly selected paths authoritative. Reserve npm's extensionless launcher before installing into a custom home-based global prefix, and retain the actual selected root in diagnostics and handoff. Cover the reported Windows 10 profile and real package installation with a home-based npm prefix.

- Validate the complete projects path and first-project destination before changing software. Use literal .NET filesystem operations to create every missing parent and test writability, preserve colliding files/nonempty folders, reject linked project destinations and avoid creating a root when project creation is skipped. Keep path types and the underlying exception in diagnostics.
- Preserve trailing backslashes in native Windows arguments, including drive roots. Exercise the production quoting helper through a compiled installer and real PowerShell, and run the full compiled installer against nested Unicode paths, preserved nonempty collisions and project skip; an explicit prepare-only mode verifies preparation without launching init.
- Give every handled Windows preparation error and replacement decision a selectable report with **Copy report**, retained on the incomplete final page. Reports include version, Windows/PowerShell, stage, selected destination, error and recent diagnostics with common credential forms redacted. Native copy leaves Retry/Replace/Cancel independent; folder failures can select another root. Compile and exercise the shared dialog and Unicode clipboard on Windows in CI.

- Fix the Inno Setup case fallback so the installer compiles on Windows. Keep isolated prerequisite checks focused on project creation, allowing PowerShell's own profile cache, and explicitly load the shell's utility module for Windows PowerShell 5.1 download/archive fixtures.
- Detect usable Node.js/npm and Git before installation and show what is already available and what must be installed. Keep prerequisites mandatory and move Codex/Claude Code installation out of the Windows component list into ordinary project setup.
- Keep preparation and its animated progress inside Setup, capturing PowerShell output without opening console windows. Show the actual failure stage, error, retry action and diagnostic file in the installer, including unexpected script exceptions.
- Reuse a previously prepared private Node.js runtime even when Setup inherits a stale PATH. Enable TLS 1.2 for Windows PowerShell downloads, retry transient failures, retain checksum verification and validate clean-user runtime preparation in the Windows checks.
- Extract verified Node.js archives through literal Unicode paths instead of PowerShell's wildcard-sensitive destination handling. Stage extraction privately, preserve an earlier runtime during repair and clean incomplete extraction files.

## Complete hosted release validation

- Run the complete project check in every required Node 22/24 Linux, macOS and Windows matrix job, including behavioral and package checks, before the publication workflow can proceed. The matrix previously ran only the light type check.
- Propagate browser-pool lock filesystem errors instead of treating a missing, read-only or full runtime directory as contention and retrying forever during shutdown or validation.
- Preserve scheduler wake-ups received during evaluation so account fallback, resumed work and task changes cannot sleep until an unrelated later event. Respect Windows `Path` when caching harness capabilities, and make fixture path/Unicode assumptions explicit. Allow forty minutes for the complete hosted matrix without reducing coverage.
- Gate concurrency fixtures on the actual acquisition of all independent workers rather than assuming every OS starts them within a short sleep; keep assertions for overlapping execution and isolated result commits.
- Release a shared-file fixture's first owner only after the service observes the competing claim waiting. Verify cancellation recovery against that task's actual retained paths, including their tracked contents, while independent Health/report work continues.
- Disable optional Git index refresh in fixture observations, matching the engine's read behavior. Polling for a clean tree cannot take an index-writing lock and interrupt the very commit being observed; a real-index regression preserves its bytes across an unchanged-file status read.
- Verify panic's control-only persistence at the actual stop boundary and on an idempotent repeat, preserving checkpointed partial files. Do not require a clean tree after explicitly restarting and force-stopping fresh task work; keep the owned-process termination, registration, authority and no-false-completion checks.
- Replace streamed chat updates atomically so concurrent readers always retain the accepted conversation, including during force-stop recovery. Retain the last snapshot, working-tree changes and service events when a restart fixture cannot settle.
- Retain a cancelled task's recovery checkpoint without reserving its agent or restarting its work. An explicit reopening restores its partial-file ownership, including after a service restart, so those files do not incorrectly block its continuation as unrelated changes.
- Reserve Router prerequisites before publishing their files to concurrent work, transferring protection to their executing unit. Attribute only changes still pending in Git: withdrawn untracked files and files another unit already committed never become phantom deletions that leave a task retrying an impossible pathspec.
- Preserve versionable dangling symlinks when excluding withdrawn untracked helper files from task snapshots.
- Add the Windows bootstrap/CLI initialization instructions after verifying the installer even when the extension publisher created their shared GitHub Release first; preserve existing release notes.

## Experimental project sounds and desktop notifications

- Add one shared **Sounds & notifications (experimental)** control, **Ctrl+N**, in project terminal dashboards, standalone chat, editors and protected Wallet prompts. It starts Off, follows the last-used live client and resets when the final client leaves or the engine restarts. Other projects, init, global dashboards and raw output stay independent.
- Coordinate event consumption in the owning engine, with leased shared runtime coordination for standalone chats when no engine is running. New human-needed calls across the project can alert once after ten seconds without input; suppressed events, old backlog, reconnects and handoffs are never replayed. Navigation, saved sends and reply starts use bounded subtle cues.
- Support quiet generated local audio, native macOS/Windows notifications and available Linux helpers. Probe Kitty's notification protocol through the actual terminal, including SSH, before using it; correlate notification clicks to still-live sources. Native helper submission does not claim verified OS delivery or exact-tab activation, and remote server audio is never presented as local sound.

## Project lifecycle and attention in terminal titles

- Prefix project dashboard and standalone chat titles with running, pausing, paused, stopping, stopped, attention or unknown markers. Seen chat/Wallet requests cease contributing without releasing their waits; actionable Health incidents retain their warning.
- Share one monotonic render/animation clock between the dashboard and title, including nested views. Respect reduced motion, title opt-out and output backpressure; the global title keeps its existing form.

## Explicit User pings and shared seen state

- An accepted agent message with the active `+@User` / `+{User}` prefix invites the human to the chat once and pings it as a new attention occurrence; plain mentions, code, quotes, escapes, examples and streamed progress stay passive. Structured task questions are posted as an explicit ping, and an agent reply that pings waits for the user. The human is never invited as an agent.
- Seen and resolved are separate, project-shared and durable (`.ptbk/state/attention.json`, never committed): a pinged message displayed during active viewing (terminal chat or browser) is seen in every client and after restarts, while its question keeps waiting. A saved response or the chat leaving `waiting-for-user` resolves it. A question written before pings existed is one implicit occurrence. A task waiting for that chat or Wallet request follows the same seen state.
- Snapshots list the unseen pings (`chats.pings`); `POST /api/chats/<name>/seen` and the `chat-seen` control method record what was displayed.
- Seen unanswered questions stay seen without expiry. Slow or hidden terminals acknowledge only frames actually displayed, and background browser tabs do not acknowledge a preloaded conversation.
- Preserve each browser conversation's scroll position during refresh, and acknowledge visible calling messages when real input resumes. Shared seen or answer outcomes also withdraw any attention effect that has not yet been delivered.
- Remove the earlier deferred scroll-to-bottom callback so seen-state refreshes retain the actual calling message in view; verify list, offscreen, long-message and post-refresh behavior in a real browser fixture.

## Wallet Mark as seen and Reject request

- Pending Wallet requests offer **Mark as seen** (the alert ends; the request keeps waiting with its fields, step and work) and **Reject request** (the request ends; the waiting work is told truthfully that nothing was provided and does not resume as signed in). Opening the Wallet page does neither. Both name the step the owner saw, so a request that moved to a new step meanwhile is not changed.
- A new step of a request (another problem or other fields) asks for attention again; the same step asked again keeps its seen state. A rejected request is not recreated or alerted on the same work's next retry (for 12 hours), while other work may still ask. `wallet-dismiss` remains as the earlier name of Reject request.

## Windows packaging icon

- Keep graphical default focus identical to terminal focus when a preferred choice is disabled.
- Use the existing 256px transparent product logo for the Electron ICO container; preserve the source PNG bytes and validate its dimensions before packaging. The original 48px installer icon was insufficient for Electron metadata.
- Disable implicit Electron publication; the existing versioned Inno release flow remains the only Windows publisher.

## Desktop completion and verification

- Preserve shared rich text, long pasted blocks, ordered attachments and clipboard images in graphical init; keep the first enabled default choice and remove terminal styling from presentation labels.
- Attach the exact initialized project after the original CLI reports successful setup/start, without guessing from registry changes or launching another engine. Bound native-terminal delivery with renderer acknowledgements.
- Make every Windows desktop check fail independently and retain the candidate installer as a CI artifact. Document local development and packaged end-to-end checks.

## Windows desktop installation and release checks

- Offer engine/CLI, a default-selected desktop controller and optional Codex/Claude installations. Preserve prerequisite verification and CLI-only handoff; desktop completion opens the shared initializer and sign-in startup opens only the tray.
- Package the desktop at the root release version, include it in the existing Inno installer and exercise the packaged Windows executable in CI without paid providers. Desktop removal preserves engine/project installations.

## Optional local desktop client

- Add a Windows-first Electron tray/controller with independent windows, the existing graphical dashboard, shared global controls and actual xterm/node-pty CLI attachments. Window closure leaves project engines and per-project supervision unchanged.
- Render the same init prompts graphically with shared rich-input payloads, native sign-in in the embedded terminal and direct CLI page fallback. Keep the separate system Node/CLI runtime outside Electron and preserve headless npm dependencies.
- Add focused controller validation tests and a packaged Windows end-to-end fixture covering multiple windows, native terminals, init cancellation and engine survival.

## Shared desktop initialization presentation

- Let attended desktop CLI children render the original init prompts through a private authenticated loopback transport, with the same validation, Back/Cancel, complete attachment payloads and native-terminal fallback. Ordinary CLI/headless input is unchanged; presentation credentials never enter persisted service environments.
- Add `ptbk dashboard --view <page>` for direct page attachment without starting or changing the engine, using the normal page loaders.

## Local desktop control contract

- Specify an optional Windows Electron client with independent windows, a login-started tray, the existing per-project supervision and explicit host-wide quit semantics.
- Keep CLI first, including future features, and require one initializer with graphical prompts plus actual native terminals for login and session attachment.
- Define default-selected desktop and optional Codex/Claude installer components without changing npm/headless operation.

## Consistent ptbk naming

-   New projects use `<home>/ptbk/project/`, including the Windows installer and Ubuntu setup. Existing folders are not moved or migrated.
-   Dashboard labels, terminal/browser titles, documentation and release-video captions use `ptbk`. Technical identifiers, environment variables, headers, trailers and historical commit parsing keep their established casing.

## Licensing information and commercial proposal

- Link the README and distribution notice to the bilingual engine licensing page, which distinguishes existing rights from the non-effective commercial and continuity proposal.
- Preserve the existing BUSL notice offline and all earlier valid grants. This documentation change does not adopt a new licence, change package SPDX metadata, or silently grant unrestricted commercial self-hosting.

## Specification: project attention, sounds and desktop notifications

-   Specified explicit `+@User` / `+{User}` invite-and-ping behavior for chat, task and TEAM questions, with durable shared seen state separate from unanswered work. Wallet actions are named **Mark as seen** and **Reject request**; Health keeps its own resolution/override rules.
-   Specified one temporary project-wide experimental sounds/notifications switch across dashboards and standalone chat, last-used-client ownership, ten-second activity suppression, no historical/delayed alert replay and capability-aware activation/SSH support. Defined lifecycle/attention title markers and one shared animation scheduler.
-   Aligned the related contracts and acceptance scenarios; recorded macOS sleep-prevention research separately as deferred work. Initialization/global notification behavior remains excluded. This change updates specifications only; it does not implement sounds, notifications, User pings or power management.

## Release video 0.119.0-47

-   Published https://www.youtube.com/watch?v=jdSEZ5OJEho on the owner-selected personal channel and verified public Studio status and watch-page playback. Prepared a factual, caption-only release video on external-action impact, batch totals and aging priority, using the immutable npm-matched revision and a disposable synthetic fixture. Preserved reproducible sources and 11 passing release tests under `releases/videos/0.119.0-47/`; publication state and receipts are recorded there.

## Release videos: discover the next published version

-   Checked all published npm versions, including prereleases, and queued one ordinary Release Video task for `0.119.0-47`, preserving registry metadata, matching Git revisions, the published `0.119.0-45` baseline and the owner's recurring authorization. No `0.119.0-46` publication exists in the observed registry.
-   Saved discovery and duplicate-reconciliation evidence under `releases/videos/0.119.0-47/status.md`. The already published `0.119.0-45` remains with its initial task; discovery performed no upload and added no scheduler.

## VS Code: visible reference colors

-   `@Name` and `{Full Name}` references now use the active theme's link color independently of semantic token styling, including `FROM @Adam`. Colors update while editing and when showing another file or a split editor; code, escaped lines and emails stay literal.

## External activity log: find what mattered in a long history

-   The Action log tile and page are now the **External activity log**, in the terminal and the browser.
-   It opens on the actions that matter most: a smart order that weighs impact against age, losing one impact point per 30 days. You can also sort by time or by impact, and saved impact itself never decays.
-   Choose the default view with collapsed batches, a fully ungrouped list, or summaries by task or by agent, and press Enter to go down a level. A task under an agent lists only that agent's actions, each action is counted once, and operations without a task stay in their own branch.
-   A 1,000-email campaign appears as one row with its aggregate impact and its counts of each outcome, never a claim that everything succeeded. Opening it shows every separate record.
-   Rows below impact 1 are hidden after aggregation, so ten impact-0 actions still form a visible impact-1 group. **Show all** removes the cutoff in any view, and actions with unknown impact stay visible in their own labelled place, with no invented number.
-   Filter by outcome to get a subtotal labelled as filtered. Back or Escape returns one level with your selection kept, and arrivals do not move you.
-   A record's detail shows what was done, the reason for its estimate, the methodology evidence, its attempts and verified links to the task, evidence, harness session and receipt. You can also reach a task's activity from the task itself (`O` in the terminal, **External activity** in the browser).
-   Clients read `GET /api/actions/view` with `grouping`, `sort`, `showAll`, `outcome`, `agent`, `task`, `batch`, `offset` and `limit`. Viewing only reads saved records and a rebuildable cache: it never retries anything, calls a model or commits.

## External actions: impact, failed attempts and bulk operations

-   Each external action now carries the executing agent's own impact estimate and short reason: the consequence if it succeeds, whatever its outcome, as a number on a decimal logarithmic scale that can be fractional or above 6. "Unknown" is a separate answer, never treated as 0, and records from before this release stay unknown without being rescored.
-   Meaningful attempts that fail, such as a refused payment, and reads that change something, such as opening an email that marks it read, are now recorded. The outcome names are `success`, `failed`, `pending`, `partial`, `uncertain` and `not-performed`; earlier `confirmed` records read as `success`.
-   Retries of one intended action stay one record with an attempt count. Two effects that really happened stay two records and can reference each other.
-   One bulk operation, such as a 1,000-email campaign, keeps one record per recipient and marks them with a shared group. Their records are saved at once and share one commit within about 15 seconds, at the end of the task or at a graceful stop, so history is not flooded and a crash loses nothing.
-   Each record states which methodology the estimate relied on: source URL, release, hash and retrieval time, or that the source was unavailable, plus the local Book revisions. A copy of the methodology is kept in `actions/.methodology/`, so a later change of the remote source cannot erase that evidence. A changed estimate stays attributable, with the original kept in the record's history.
-   Fixed: records of the engine's own operations under `actions/.engine/` were saved but never listed.

## Knowledge: a Book can reference shared knowledge by URL

-   `KNOWLEDGE <url ending in .book>` now loads that Book as knowledge through a cached snapshot under `.ptbk/knowledge/`. Only its `RULE` and `KNOWLEDGE` text counts: it never registers or runs another agent, adds teammates or changes a model, and it grants no authority.
-   Task turns receive the text. Chat replies and consultations get its source, release and hash with where to read it, so the source is not loaded into every request.
-   The latest URL is revalidated at most hourly, an immutable release such as `.../1.0.0.book` is never requested again once held, and a new release reaches the next task attempt without a new engine.
-   During an outage the verified earlier content stays in use and is labelled as a cached copy. An unavailable source is stated plainly, and agents are told its rules were not applied. Set `PTBK_KNOWLEDGE_SOURCES=off` to stop retrieving, keeping what is already held.

## Expert and Teacher: your project's Adam now reaches them too

-   Expert now builds on your project's own Adam and adds the running engine's expertise on top. Teacher, and any local specialization of Expert, receive your project's rules and knowledge through it. Two projects with different Adams therefore have different effective Experts on the same engine.
-   `Adam -> Expert -> Adam` is reported as an inheritance cycle. If a project has no Adam yet, Expert stays usable to repair it and says that Adam is missing, without substituting another one.
-   New and unchanged Adams now reference the shared impact methodology through `KNOWLEDGE https://ptbk.io/book/external-action-impact.book`, with a rule saying when to apply it. A customized Adam is left as you wrote it, and removing, pinning, replacing or inlining the source survives later updates.
-   Fixed: an older unchanged core Book could lose template rules during an update, because it could merge against a newer template than its own and read the rules it never had as your deletions.

## Release videos: a dedicated agent and ordinary recurring discovery

-   Added the editable Release Video agent for the owner's authorized personal-YouTube release videos, starting with 0.119.0-45, and an hourly ordinary task that discovers published versions and queues one publication task per version.
-   Added release evidence, a reproducible invitation-parser demonstration and sources for the first caption-only video. After the owner selected the channel and completed access, published 0.119.0-45 on Pavol Hejný's specified channel (`UCH76EQk6XKI6WF7k_Pdh2GA`): https://www.youtube.com/watch?v=lMl8T_zR2hs. Verified public visibility in Studio and playable watch-page metadata; retained the publication receipt and earlier access history.
-   Documented per-version ownership, Studio/action-record reconciliation and confirmed video receipts to prevent duplicate uploads after retries or restarts. Preserved the source conversation and added the agent as a participant.
## Git: Wallet operations stay out of project history

-   Wallet changes, imports, recovery-word replacement and reset no longer create metadata-only Git commits. Account labels and service URLs stay out of commit messages.
-   Remove the Wallet audit setting, pending queue and retry mechanism, and the Git helper for intentional empty commits. Ordinary scoped commits still record changes to versioned files, including external-action records.

## Windows installer

- Fixed a release blocker: the Windows check still expected the wording from before the private Node.js runtime, so it failed even though the installer was right, and that failure stopped publishing. A new test on every platform now compares the two.
- Automatically prepare a verified private Node.js runtime when Node or npm is missing or incompatible, retaining existing tools.
- Add Promptbook branding, license acceptance and Start menu entries for Promptbook and ptbk.
- Report incomplete setup on the final page and through a nonzero installer exit code.


## VS Code: reference navigation and occurrence highlighting

-   Ctrl+click/Cmd+click, F12 and Peek Definition use the full `@Name` or `{Name}` reference as a link and select the target agent, task or chat name, including changes in open and newly created Book files.
-   Selecting a reference or its declaration highlights equivalent names in both reference syntaxes, using the engine's case, accent and separator normalization. Reference colors follow the editor theme; code, escaped lines and emails stay literal.

## Releasing: publish the extension alongside npm

-   After all release checks pass, npm publication and the VS Code extension run in parallel. The Windows installer still waits for npm because its bootstrap verifies installation of the exact published version.
-   Both asset publishers tolerate the other creating the GitHub Release concurrently. An unrelated release lookup error still fails instead of being treated as a missing release.

## Chats: work can move to another agent

-   Asking a chat to give a task to someone else moves it: the previous agent stops at its nearest safe point, and the new one takes over only once it is free, so a task never has two owners and no agent holds two tasks.
-   The new agent starts its own session and continues from the partial work. The earlier agent stays in the task's Book, and the new session shows which one it replaced.
-   A name that matches no agent is refused and nothing changes. Moving only later occurrences of a recurring task is not supported yet and is refused with an explanation.

## Harnesses: Cline is no longer a supported harness

-   Cline can no longer be selected or added, and it is gone from the harness lists in help and setup.
-   A `CLINE` record already in `ptbk.json` stays there as written, and Promptbook says plainly that it is no longer supported and how to remove or replace it. Promptbook never swaps in a different tool on its own.

## Chats: ask about, change, cancel or follow existing work in plain words

-   Chatter can now look up what is going on, change running or finished work, accept a partial result, cancel work, stop a recurring task and tell you when something is done, without you naming tasks, agents or sessions.
-   Each change is appended to the task's Book, and the dashboards and the chat show separately whether it is Saved, Delivered or Applied, or why it is waiting.
-   A running turn is interrupted at its safe point and continues with the change; a pause or a person controlling that session holds delivery back, and a task never records a result against instructions that have since changed.
-   Cancelling keeps the Book, prior results and any partial changes, and is never reported as success; asking about status or to be told when something is done changes nothing.

## Harnesses: every agent session is visible, and you can deliberately step into one

-   The Harnesses tile and page replace Current work in the terminal and the browser: they list every open harness session, including idle ones, with its agent, task or chat, state, tool, billing path, model and usage; ended sessions stay available as evidence, not as live work.
-   Selecting a session always opens the same read-only detail, even when its harness has no client to open.
-   Entering a session asks first: Do not enter is the default, Watch only uses the read-only view, and Control offers an exclusive takeover of that one session while other work continues.
-   Work interrupted by a pause now continues in its own harness session, keeping its context, where the installed harness release supports it.

## Pause: task work stops at its nearest safe point and chats keep working

-   Pausing or stopping the engine now interrupts running task work at the nearest safe point and keeps its checkpoint, instead of waiting for it to finish.
-   An operation that cannot be interrupted is shown as settling until it reaches its own boundary; nothing new starts meanwhile.
-   Chats keep answering during a Pause, and stopping from Pause does not wake suspended work.

## Work: the limit of five things at once is gone

-   Promptbook no longer has a shared limit on tasks and chats running at once. Each agent still works on one started task at a time and can answer any number of chats, so six agents, or more, can work together
-   Screens show plain counts of active, waiting and queued work, with no "3/5" figure. Work that has to wait now says why: its agent is busy or another run is changing a file it needs
-   A saved `execution.maxConcurrentWork` no longer limits anything. `ptbk lint` reports it as obsolete without changing the file, and the next configuration migration removes it and records its old value

## Chats: +@Name brings an agent in, and a plain @Name only refers to it

-   In a chat message, `+@Adam`, `+{Adam}` or `+{Frontend Developer}` invites that agent if needed and asks it to reply. An agent that is already a member is not added twice
-   A plain `@Adam` or `{Adam}` no longer changes who replies or which question an answer goes to, even when Adam is a member
-   The plus only counts at the start of a message or after a space or opening bracket, so `x+@Adam` does nothing. It also does nothing inside code, quotes, escaped text or examples
-   A `+` in front of an unknown name, a task or a chat refuses the message and saves nothing, so you can correct it and send it again
-   Several agents addressed in one message each answer in turn. One message never answers more than one waiting question, and a restart carries on with the same agents without reading old messages again
-   An agent in a chat can now invite another agent when you ask for it in words, using the same operation
-   The VS Code extension treats `+@Name` as the same reference, with the plus outside the name, and knows `TASK CHANGE` and `TASK REOPEN`

## Tasks: a task can be changed, reopened or cancelled by appending to its Book

-   A new `TASK CHANGE <timestamp> <task|occurrence|future> [<chat>]` line adds an amendment under the original instructions, which stay in the Book. Agents receive only the amendments that apply to their run: an `occurrence` change ends with that run, and a `future` change waits for the next run
-   Scheduling values under a `TASK CHANGE`, such as `TASK AGENT`, `TASK PRIORITY`, `TASK AFTER`, `TASK DUE DATE` and `TASK REPEAT`, replace the earlier value while the earlier line stays. Two different values with no change between them are still reported as a conflict, and an invalid new value keeps the old one
-   A new `TASK REOPEN <timestamp> [<chat>]` line starts the same task again and keeps its earlier `TASK DONE` lines as history. `TASK STATUS todo` alone no longer looks like a way to reopen finished work
-   `TASK STATUS` now also accepts `cancelled`, which ends unfinished work without counting as success, so tasks that depend on it keep waiting. `TASK STATUS` can be repeated, and the last valid value counts
-   A recurring task can drop one run by cancelling it under an `occurrence` change, and its schedule carries on. One finished run can also be reopened, which reuses that run instead of adding another

## Wallet: adding a website login in the terminal can finish again

-   The dashboard's form for adding a website login could never finish. At its last step, the optional additional fields, leaving the field empty was refused with "A value is required", and Esc discarded the whole login with the typed password. An empty field now finishes the form and saves the login. Logins saved in the browser were not affected

## Tools: the model endpoint is chosen from a list

-   Changing a harness tool's endpoint in the terminal now shows a list, Default, Official, Local or Another base URL, with only what that harness can reach. Before, you had to type a word or a URL and nothing showed which were valid
-   Choosing Official, here or with `--base-url official`, now saves that choice. Before, it was treated like Default and nothing was saved

## Pickers and composers: the mouse now works in the terminal

-   Wizard pickers, toggle lists and the dashboard's new-chat picker now take clicks and the wheel. In a single-choice picker, a click focuses an option and a click on the focused option confirms it, so a stray click cannot choose anything. In a checkbox list or toggle list, a click toggles the option. The keyboard works as before
-   Clicking in a composer places the cursor: wizard text steps, chat and the Book editor. A click never submits
-   While one of these has focus, selecting text or scrolling back in the terminal needs a modifier, usually Shift, or Option on macOS. Set `PTBK_TERMINAL_POINTER=off` to keep the terminal's own selection and scrollback. Dashboard pages and tiles do not take the mouse, so selection there works as usual
-   Windows consoles stay keyboard-only unless you set `PTBK_TERMINAL_POINTER=on`
-   The chat composer now shows its cursor. Before, it had none, so you could not see where typing would land
-   Answers an agent offers in terminal chat are now a selectable list: with an empty composer, ↑↓ choose and Enter sends, and a click focuses and a second click sends. Before, only the first nine could be chosen, by number, although an agent may offer up to 50. The number keys still work, and a draft is never lost to a choice
-   Messages in chat and the Book editor, such as "Not sent: …" or "Not saved: …", now have their own line. Before, they came after the long key legend and were cut off at common terminal widths, so a failed send or save could go unseen
-   Moving the cursor inside a long text no longer scrolls it. Before, moving up kept the cursor pinned to the bottom row of the field

## Files: the terminal dashboard shows images where the terminal can

-   Opening an image on the Files page now displays it in terminals with an inline image protocol: iTerm2, WezTerm and mintty (PNG, JPEG, GIF and WebP) and kitty and Ghostty (PNG). Before, every terminal only said that the browser dashboard shows the image
-   Other terminals keep showing the file's type and size. So do tmux and screen, which do not pass images through. An unsupported type or an image above the existing 4 MiB limit gets a note saying why it is not shown, and a GIF is not played under reduced motion
-   VS Code's terminal shows images only with its `terminal.integrated.enableImages` setting, which ptbk cannot see. After you turn that on, set `PTBK_TERMINAL_IMAGES=iterm`. Set `PTBK_TERMINAL_IMAGES=off` to turn images off in any terminal
-   The image is sent once and again only after its area was repainted, for example after a resize, so live updates stay light. Only base64 image data reaches the terminal unfiltered

## Usage: calculated costs now use real current prices

-   The engine now reads each harness's current token prices once a day and keeps them under `.ptbk/pricing/`. Before, nothing ever downloaded a price list, so the Usage page could never show a calculated API cost or a token-price equivalent outside hand-written fixtures
-   OpenAI Codex, Claude Code, Gemini CLI, Qwen Code, Cline and OpenCode each name the provider sections they are billed under, in the public [LiteLLM price catalog](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json). GitHub Copilot bills requests rather than tokens, so its usage stays unpriced instead of getting invented rates. A model the catalog does not price in plain per-token rates also stays unpriced, for example tiered models
-   A new observation is saved only when the rates changed. Earlier usage keeps the rate of its time. Usage from before the first observation is labelled as an estimate
-   The download runs in the background and contains no project data. An unavailable list records nothing, logs one note and is retried after three hours. It does not delay work or touch usage. Set `PTBK_PRICE_LISTS=off` to switch it off, or to a URL to use another catalog with the same format

## Init: selected Wallet logins can be tested before the project is created

-   After you choose logins from a Bitwarden export in `ptbk init`, you can test them with a real sign-in, using the same check as **Test** on the Wallet page. The question defaults to No
-   Each test runs in a temporary browser outside the project folder, which is removed afterwards. Nothing is written into the project before the final confirmation, and your browser sessions are untouched
-   You see each step and can enter a one-time code in a protected input. Esc or an empty code stops that test
-   Every saved login keeps its result. One that was refused or could not finish stays unverified, and init's final notes give the reason

## Wallet: a credential test looks for an emailed code itself before you have to copy it

-   When **Test** reaches a one-time code step, a short session of Fixer now looks for the code in what agents can already read, such as a signed-in webmail in the project browser. A code it finds is entered once and the test continues without you
-   The protected code input stays open while it looks. Entering the code yourself ends the search, and when it finds nothing the test simply keeps waiting for you. If the website refuses a found code, the test asks you for the current one
-   The session only reads, gets no Wallet access and never asks you anything. The code is kept nowhere. It is not a task or a chat and adds no trace folder or commit
-   Its usage counts in the project's usage as `wallet-test` work and is stored in ignored local runtime storage (`.ptbk/usage/usage.jsonl`)

## Wallet: agents create and change logins with a generated password they never see

-   When authorized work needs a new account, or a password change or reset, an agent now fills the form's other fields and calls the new `wallet_create_login` browser tool as the last step. The Wallet generates a strong password within the length the form allows, enters it in every new-password field (and the current password of a saved login when the form asks for it), submits the form and keeps the login encrypted for the page's actual origin. Before, agents could only sign in with saved logins: the Wallet had no way to receive credentials an agent's work created, so the agent had to ask the owner or keep them somewhere unprotected
-   The agent never sees the password, and nothing stays readable in the page. Nothing asks the owner for a confirmation. A new login stays unverified until it is tested
-   A form the website shows again, or one stopped by a CAPTCHA, restores the Wallet's earlier state. A changed login keeps its earlier password until the first sign-in shows which one the website holds, so a change that only seemed to work cannot lose access
-   The new `wallet_correct_login` tool corrects a saved login's username or label without asking. Its website and password stay as they are, so a page's text cannot redirect a saved password to another site

## Releasing: the VS Code extension uses trusted publishing when the Marketplace token is refused

-   The Publish workflow's `vscode-extension` job could not publish to the VS Code Marketplace because the token it falls back to (the organization's `VSCE_TOKEN`) has expired. The same token already stopped the last publication from the former extension repository (1.0.70, "The Personal Access Token used has expired"). The Marketplace listing therefore stays at 1.0.69 until a working credential is available.
-   When the Marketplace refuses the token (expired, revoked or without access), the job now tries trusted publishing (OIDC) from GitHub Actions instead; the job already has the `id-token: write` permission. Without any token it uses trusted publishing directly, as before. Other failures, such as a version that already exists, are not retried with another credential.
-   When nothing is accepted, the job names the remedy: set a new Azure DevOps Personal Access Token with Marketplace (Manage) access as the `VSCE_PAT` repository secret, or configure trusted publishing for the Promptbook publisher, then rerun the job. No new version is needed, because the npm package and the GitHub Release are already complete.

## Releasing: a failed VS Code Marketplace publication shows its reason

-   When the Publish workflow's `vscode-extension` job cannot publish the Book extension to the VS Code Marketplace, its log now shows `vsce`'s own messages, which also appear as annotations, for example an expired or insufficient access token. Before, `vsce` reported them on its captured output, which was dropped, so the 0.119.0-44 job ended with only "Command failed: … vsce publish …". A successful publication now shows `vsce`'s output too.

## Releasing: stale installed packages stop a release at once, with the cause

-   `npm version …` (and so `npm run release:prerelease`) now checks before any release check that the installed direct dependencies match `package-lock.json`, and that the lockfile matches `package.json`. Otherwise it stops at once, names each affected package and asks for `npm ci`. No version is changed. Before, a pull or merge that added packages without a following install failed the release minutes later inside `check:full`. The VS Code extension's new type library, for example, failed as `TS2688: Cannot find type definition file for 'vscode'`.

## Wallet: a CAPTCHA is solved before the login is entered; a Wallet test can be taken over to solve it

-   The Wallet now recognizes an unsolved CAPTCHA (reCAPTCHA, hCaptcha, Turnstile and similar widgets whose response is still empty; invisible widgets and badges do not count). It enters a login, additional field or one-time code only into a form without one. Before, it submitted into the unsolved CAPTCHA. The site then showed its login form again, which counted as a **rejected password**: a Wallet test reported **test rejected**, and ordinary work created a request to update a login that was fine. A CAPTCHA page after a submission no longer counts as signed in either.
-   In ordinary work, `wallet_login` reports the CAPTCHA as a further step. The agent solves it as before, then calls `wallet_login` again, and the Wallet enters the login.
-   A Wallet **Test** that meets a CAPTCHA brings its login window forward when the project browser shows windows, and waits up to ten minutes. The progress reads "Solve the CAPTCHA of … in the browser window …". Once it is solved, the test signs in again with the saved login, never with what was typed in the window, and checks the result. The test can be cancelled while it waits. A headless browser has no window to take over, so the test ends as unverified (incomplete) with that reason, never as a bad password.
-   While a test waits for the owner (a code, an approval or a takeover), the web dashboard now shows its step without the trailing "…" of ongoing activity, as the terminal already did.

## Wallet: a sign-in waiting for an approval on another device is no longer taken as signed in

-   After the password or a one-time code, some websites wait until the sign-in is approved in their app or on another device. The Wallet now recognizes such a page: a short page without any field to fill whose wording asks for that approval. Before, any page without a login form counted as a successful sign-in, so a **Test** reported such a login as **verified** although nothing had been proven, and ordinary work was told it was signed in.
-   The Wallet test now waits at that step with its login, up to ten minutes as for a code. The progress reads "Waiting for you to approve this sign-in where … asked"; there is nothing to enter, and the test can be cancelled. Once the website continues to its signed-in page, the login is **verified**. Approval not given in time, a declined or expired approval, or a cancellation ends the test as unverified (incomplete), never as a bad password. A code followed by an approval, or an approval followed by a code, is handled in one test.
-   In ordinary work, `wallet_login` reports the approval as a further step. Called again on the approval page, it tells the agent that there is nothing to enter, that the page usually continues once approved, and that only the account owner can give the approval (through `browser_request_user_action`).

## Task purpose: status and the Tasks tiles show content work first

-   `ptbk status`, `ptbk status --json` and the live snapshot behind both dashboards now carry each source-backed task's effective purpose. Before, only engine-owned tasks had one there, so supporting system work written in task Books, such as Router's `Assign routing: …` tasks, appeared unmuted between content tasks.
-   The pretty status lists content and unclassified tasks first, and supporting system work after them in muted text. The raw status names the purpose (`· system work`).
-   The Tasks tile in the terminal and web dashboards shows a ready content or unclassified task as "next" ahead of ready supporting system work. System work is "next" only when nothing else is ready.

## Wallet: the reset warning in both dashboards is the engine's own

-   **Reset Wallet** in the terminal and web dashboards now shows the engine's all-data-loss warning, which the Wallet view carries while a reset is possible. It names the services and accounts, labels, usernames, passwords, additional login fields and any retained legacy TOTP data. Before, both dashboards showed their own older copy, which named "TOTP generators" and left out additional login fields.

## Task purpose: tasks created in a chat, including by Tasker, can carry their purpose

-   The chat agents' `create_task` tool takes an optional `purpose` (`content` or `system`, relative to this project). The new task is written with `TASK PURPOSE CONTENT` or `TASK PURPOSE SYSTEM`. Before, Talk to Tasker, the main way to author tasks, could not record a purpose, although Tasker's instructions ask it to classify new work where useful.
-   Leaving it out keeps the purpose undefined, which is valid, and an unusable value is ignored rather than failing the task. The running engine and `ptbk chat` without a service build the new task's commitments the same way.

## Task purpose: engine-authored routing and repair tasks are system work

-   The tasks the engine writes for Router to choose an executor (`Assign routing: …`) and for Fixer to repair the project's own setup now carry `TASK PURPOSE SYSTEM`. Fixer's tasks cover the project health check, impossible execution requirements, Router's execution setup, core template reconciliation and synchronization conflicts. In any project this is supporting work, so the default task views show it muted in the lower supporting group instead of between content tasks. Before, these tasks were unclassified.
-   This changes presentation only: scheduling, priority and permissions stay as they were. A question on such a task stays conspicuous. Tasks whose purpose depends on the project keep an undefined purpose until Tasker, Router or the working agent classifies them: Teacher learning, goal discovery, failing-check fixes and the initial Expert task.

## Health: a memory shortage on Linux adds swap by itself

-   When available memory falls below `limit.memory` or runs out on Linux, and no swap is active, the Health sub-engine now adds the planned swap file by itself. It does this only with privileges the engine already has (it runs as root, or `sudo -n` works). It uses the same operation as the Health page's swap action, before anyone is asked. Before, swap was only ever added after the operator pressed that action.
-   It never prompts for a password, overwrites an existing file, adds swap next to swap that is already active, or writes `/etc/fstab`. The Health page shows the size, path and outcome as the incident's automatic remedy, with the `/etc/fstab` line that keeps the swap after a reboot. When it cannot act, the remedy says why, for example missing administrator privileges or swap that is already active.
-   One attempt serves the soft and the hard memory incident of the same shortage. Memory asks for help with the same rules as before, but never while the remedy is running. An incident whose condition already stopped holding is recovering and no longer asks for an action, which also removes a short false request right after a successful disk cleanup.

## Adam: shared writing rules

- Adam now supplies English rules for factual accuracy, preserving the author's meaning and voice, and direct writing without stock AI phrasing. Newly initialized agents receive them through ordinary inheritance; Adam keeps its general role without a writing-specific goal or a fixed output language. The repository's own Adam uses the same rules, and the previous default is retained for safe template updates that preserve project customizations.

## Action log: the GitHub repository created by initialization is recorded

-   When `ptbk init` creates the project's GitHub repository, it now saves a confirmed external-action record under `actions/.engine/initialization/` and commits it (`Action - Create repository · GitHub`) before publishing. The record names the engine-owned operation (**System operation: Initialization**) instead of an invented task or source file. The Action log lists it as `engine · Initialization`. Before, this remote effect left no audit record.
-   The setup now saves its intent before the creation request. If the request reports a failure but the repository exists afterwards, or a rerun finds a repository an earlier request created without an acknowledgement, the creation is recorded and reused, never requested again.

## Tasks: a discovered technical prerequisite pauses the task until it is done

-   An agent that finds a technical prerequisite its task cannot continue without (for example an accounting task that needs an XML parser) can call the new `create_prerequisite_task` tool and end its turn with the new status `waiting-for-task`. Before, the only way out was to report the task as blocked, which failed it, or to do the supporting work inside the content task.
-   The prerequisite is committed at once as an ordinary task of its own, separate from the waiting task's result. It has `TASK PURPOSE SYSTEM` (or CONTENT when the agent says so), `TASK PARENT` naming the waiting task, an optional `TASK AGENT` and the waiting task's priority, so it is not starved. The waiting task gets `TASK DEPENDS ON {prerequisite}` in its own Book and keeps its own purpose.
-   The waiting task is checkpointed with its changed files and recorded external actions. Views show it as waiting for its dependency, never as a question for the user. Its agent may start the prerequisite despite the one-started-task-per-agent rule, because it belongs to the same chain. Other tasks for that agent still queue.
-   When the prerequisite is completed, the task continues from where it stopped, also after a restart. It is told that its confirmed external actions are done and not to repeat them. If the prerequisite is retired, marked failed or removed instead, the task resumes and is told so. A prerequisite that is still being recovered keeps the task waiting.
-   Fixed: a task Book or brief that the engine published while another task was capturing its changes was sometimes reported as "changed while several tasks worked and no task claimed or reported it", although the engine committed it itself.

## Initialization: Wallet setup and import are part of the draft

-   Choosing **Set up Wallet now?** in `ptbk init` (and the global dashboard's New project) now shows the 12 words for recovery and the optional Bitwarden import inside the wizard, before the final review. Before, both ran after **Create and start project**, so the project was already written when they asked their questions.
-   The words, the key material and the selected logins stay only in the wizard's memory. Nothing is written until the final confirmation, and the target folder does not exist before it. After confirmation the Wallet is created in the final folder (also when the review renamed it) with the words already written down, and the selected logins are saved. No more questions follow the confirmation. Going back keeps the confirmed words and the import selection. Answering No, choosing a destination that already has a Wallet, or cancelling discards them.

## Wallet: additional reusable login fields

-   A saved login can now keep additional fields that a website asks for besides the username and password, such as a date of birth, a security answer or a customer number. They are added when a login is added or updated (terminal: named one by one with masked values; web: **Additional login fields** in the login dialog), stored encrypted inside the login's record and never shown again. Views list only their names. An update keeps them unless one is changed, or removed with an empty value. A value that may change can be kept marked as uncertain, so it need not be asked again.
-   The trusted sign-in fills the fields the login form asks for from the saved ones with a matching label, also on a sign-in question step after the password. A masked answer field there is no longer mistaken for the login form returning (a false "rejected").
-   When a form requires a field the login does not have, nothing is submitted. One protected Wallet request names exactly the missing fields (`Enter` on the request in the terminal, **Add the fields** on the web), and the agent is told never to ask for them in a chat. The owner's values are saved with the login and the waiting work signs in again. A credential test reports such a field as incomplete, never as a bad password.
-   Bitwarden import takes text and hidden custom fields as additional login fields. Boolean and linked custom fields are reported as not imported, and a replaced login keeps its other saved fields.
-   The Wallet's own sign-in now chooses an offered **Remember me**, **Stay signed in**, **Keep me signed in** or **Trust this device** option of the login or code form before submitting, so later work needs no new sign-in or factor. Other checkboxes, such as newsletter consent, are left alone. Before, only the agent was told to choose these options.

## Wallet: Test one saved login through a real sign-in

-   Each saved login on the Wallet page (terminal and web) offers **Test** next to Update and Remove (`T` in the terminal). Only that one account is tested, not every account of the service. The test opens the website in a separate, fresh browser login context with no existing sessions, follows an evident "Sign in" link when the page shows no form, and signs in with the same trusted Wallet sign-in and verified-result check as ordinary work. An existing signed-in session therefore cannot make a wrong password look valid, and that session is neither signed out nor replaced.
-   Adding or updating a login from the Wallet page runs the same test after saving. Saving and verifying are separate outcomes: the login is kept whatever the test finds.
-   Progress is shown live with the login. Afterwards it shows **verified**, **test rejected** or **unverified (test incomplete)** with the time and a concise reason, for example when no login form was found, the site asks for another step such as a code, or the website or browser is unavailable. A temporary outage is never reported as a bad password, and a login never tested reads as unverified. The latest result is stored inside the login's encrypted record (ignored local Wallet state, never in Git), with passwords and other secrets redacted, and it survives a restart. Updating the login clears it, and a result about values changed during the test is dropped.
-   A test is not a task, run or credential mutation: it creates no task Book, trace or commit.
-   When the website asks for a one-time code after the password, the test waits with its login for up to ten minutes: **Enter the code** on the web, or Enter on the login in the terminal (masked input). The code is entered once into the test's own login context and never stored or kept in the result. A refused code asks for the current one, up to three codes. A running test can be cancelled (`X` in the terminal, **Cancel test** on the web). A missing code or a cancellation ends the test as unverified (incomplete), never as a bad password.
-   Not covered yet: codes the test obtains from an inbox by itself (the test runs without an agent).

## Wallet: one-time codes through protected owner input, never a chat

-   When a site asks for a one-time code after the Wallet signed in, the agent first gets it itself from an email or another channel it can already read. A code is used once and is not a credential. Only when it cannot does `wallet_login` with `requestCode` create one protected Wallet request, with the ordinary Wallet attention, and the task waits for it. The agent is no longer told to ask for such codes through a browser user-action chat.
-   The owner enters the code on the Wallet page: Enter on the request in the terminal (masked input), or **Enter the code** on the web. The Wallet holds it in memory only, nev…38066 tokens truncated… writing follow-up tasks are told the canonical format and the current creation time; a new task Book that is invalid or reuses an existing name is sent back for repair before the result is accepted.
-   Core agents and default roles are written as `AGENT …` Books; core agents are created only when no Book uses their name. `DELETE RULE …` is recognized as one complete keyword. Init's first task is recognized by its origin on reinitialization.

## Service lifecycle, diagnostics, global dashboard and Chatter

-   One engine-owned lifecycle shared by CLI, terminal, browser and API, with exactly four live states: `running`, `pausing` (the current task settles, then `pause`), `pause` (alive and controllable, no task runs or starts) and `stopping` (the current task settles, then orderly shutdown). Pause/stop never start a next task, follow-up, Manager, Teacher, Fixer or discovery task (claims are serialized with control decisions) and never suspend the harness. New `ptbk pause` and `ptbk resume`; resume also cancels a pending pause, stop or restart without replaying the current task. Replacing a pending stop with pause needs explicit confirmation against the current decision revision (noninteractive callers get the conflict instead of a hidden prompt). One-shot results distinguish pending from completed outcomes.
-   `ptbk stop` is now graceful by default (`--after-task` is accepted as a hidden compatibility flag); `ptbk stop --force`/`-F` interrupts owned work immediately, keeps its recovery record and never marks it done. Stop works for daemon and foreground owners alike, is confirmed only after the owner ended, and the engine records an intentional stop itself — cancelling a pending stop leaves no permanent-stop setting. OS termination signals drain gracefully and are not treated as an intentional stop; owning terminals (foreground start, run) stop gracefully on the first Ctrl+C and force on the second.
-   `ptbk restart` drains like a graceful stop (with visible restart intent), releases ownership and starts exactly one replacement with the same project, configuration and installation: the daemon's supervisor relaunches its worker (exit code 75), a foreground owner restarts in place (never becoming a daemon). Engines without the shared restart fall back to stop-then-start.
-   Owner-only cleanup: every shutdown path (graceful, restart, internal force stop) removes the owner's own discovery entry, process record and lock with bounded steps; a lock conflict names the verified owner or states the uncertainty of a possibly reused PID instead of taking over.
-   Dashboards: a visible **Service controls** panel in the terminal and browser (P pause/resume, U cancel, X graceful stop that never escalates, R restart, F force stop with confirmation; pairing renewal moved to V). Initially collapsed **execution details** (E: agent, harness, concrete model and thinking level of the actual run in the harness's own terminology — reported/requested/automatic/not-applicable/unknown kept distinct, with the source of each value and separate consultation contexts; the last run is labelled historical) and **browser details** (B: effective profile source and path, requested/actual mode, health, ownership, last redacted failure, automatic recovery; 1 recheck, 2 retry startup, 3 restart the project browser). The same information is in raw status output and the API snapshot (`service.lifecycle`, `execution`, `browser`).
-   The project browser now tracks its health, retries a failed launch automatically within a bound, detects a lost connection and relaunches on the next use, coordinates automatic and manual starts (never two owners) and defers a manual restart until the current task's browser use ends. It never kills other browsers or restarts the engine.
-   `ptbk dashboard --global`: a continuously refreshed table of every running engine of your OS user, from any directory and across installations/versions (project, path, version, PID, mode, live state, current work). It stays open with zero engines, shows later starts, labels ended engines, keeps the selection stable, attaches to a project's ordinary dashboard without `cd` (Q returns to the table) and never starts a worker or touches project locks; `--raw` streams plain events. Engines register in a per-user discovery registry (`<Promptbook app data>/services/`, no credentials); verification uses the project's own process record and proven-dead entries are removed.
-   **Chatter** is the fifth core agent (`agents/.core/chatter.book`, ordinary Adam inheritance, OPEN): created when missing with TEAM access to every other initialized role (never itself) and Expert, after the default roles so its team covers the completed set; existing customized Books are never rewritten. New chats without an explicit agent offer **Chat with Chatter** (Enter) or **Choose another agent** (every valid alternative) in `ptbk chat`, the terminal dashboard and the browser; noninteractive and API chat creation default to Chatter; a missing/invalid Chatter is diagnosed, never silently replaced. Existing and agent-authored waiting chats keep their real participants.
-   Conversation-scoped TEAM consultations: an agent answering a chat (e.g. Chatter) can consult teammates through `consult`; each bounded exchange is an internal two-agent chat linked to the conversation and committed as its own scoped authoring operation — no fabricated task, no participant switch.
-   Task evidence now lives in `traces/<task-file-basename>/`: the actual source filename without its final `.book` (or legacy `.md`), copied literally — not the normalized TASK name. Each run records a `provenance` event with the declared name, source path and source revision (Git blob hash). Task sources whose basenames collide (e.g. `a.book` and `a.md`) are blocked with an explanation instead of sharing evidence. Evidence that older engines stored under name-derived directories stays in place, is linked as `historical-evidence` when verifiably the same task, and is shown by `ptbk list <task>`; `ptbk list --json` returns each task's trace path.

## Viewing a service of another ptbk version

-   `ptbk dashboard` and `ptbk status` no longer crash with an internal error (`Cannot read properties of undefined`) when the running service was started by another ptbk version (for example a linked checkout while the global installation is older or newer). Engines report a control contract in `identify`; when it differs from the client's, the view opens through the service's own installation (still holding that exact version), so it shows that engine with its actual version. The global dashboard attaches the same way.
-   If the service's installation is gone, the command explains the version difference and how to continue (`ptbk stop` then `ptbk start` to switch versions, or `npx ptbk@<version> dashboard`) instead of misrendering it. One-shot results after `pause`, `resume`, `stop`, `restart`, `start` and `init` show the service's actual version and process identity without guessing its live details.
-   Release: the **Check ptbk** workflow passes on Windows again (a browser-profile test assumed POSIX absolute paths), so tagged versions are published again.

## Named tools, versioned configuration, Git synchronization and the Windows installer

-   **Named tools.** Browsers and harnesses are ordered records in `ptbk.json` `tools` (`type` `BROWSER`/`HARNESS`, `variant`, kebab-case `name`, optional `description`, `isEnabled`), replacing the singleton `browser` setting and the `harnesses` map. Browsers have `profile.source` (`MANAGED_GLOBAL`, `PROJECT`, `USER_EXISTING`, `CUSTOM` + `path`), `isHeadless` and `executable`; harnesses have `authentication` (`NATIVE` or `API_KEY`), `apiKey` (`${{ env.NAME }}` references only), `accountProfile` (separate native login contexts for Codex `CODEX_HOME` and Claude Code `CLAUDE_CONFIG_DIR`), `model`, `thinkingLevel` and `models`. Several instances of one variant form a fallback chain in array order: the first usable instance serves work and a quota/authentication failure moves the retry to the next one at once (an explicit `TASK HARNESS <tool-name>` is never broadened). Different variants are still chosen for suitability. Ambient API keys never turn a native instance into API billing; `PTBK_OPENAI_CODEX_USE_API_KEY` is superseded by explicit `API_KEY` tools.
-   **`ptbk tool list|show|add|modify|enable|disable|remove (delete)|move`** — one shared implementation used by init, the CLI, the terminal dashboard (`T`), the browser dashboard (Tools card) and the API (`POST /api/tools`). Every real change is committed immediately as its own `ptbk: ` commit, also while a task runs (the change is planned on HEAD, so someone else's uncommitted `ptbk.json` edit is never swept into it); no-ops and refusals commit nothing. Disabling/removing the last enabled browser or harness needs `--yes`; changing a tool that active work holds needs `--force` (the work finishes with the configuration it acquired) or the separate `ptbk stop --force` — there is no tool force-stop. New keys come in through `--api-key-stdin` (hidden input) and go to the ignored `.env` with timestamped `# … ptbk: added — …` comments; replaced or retired lines are commented out, never deleted, and a key is retired only when ptbk added it and nothing else uses it.
-   **Live tools.** The engine re-reads `ptbk.json` and `.env` before every task, while idle and when they change during work: a tool added or enabled from another terminal or the dashboard is usable at once, also by the task already running (agents see browsers through the new `browser_list` tool and pick one by name). With no usable browser or harness the engine stays `running` and shows **waiting for tools** with the concrete enable/add/repair action; `ptbk start` and init no longer treat missing tools as unfinished setup.
-   **Versioned configuration.** `promptbookVersion` records the engine that initialized or last migrated the project. A newer engine applies the applicable migration steps and commits the whole pass once (`ptbk: Migrate configuration from <old> to <new>`, also for a version-only pass) before new work; an older engine refuses (no writes) and asks for an update. A configuration without the field is treated as `0.119.0-21`. The first migration (bound to `0.119.0-22`, the first release shipping it) converts the browser and harness settings into named tools (native authentication kept; `apiKeyEnv` becomes an inactive `apiKey` reference), renames the boolean settings to their `is…` names (`execution.isCommitEnabled`, `traces.isCommitted`, `server.isEnabled`, `service.isPersistent`, …, false values kept), canonicalizes enum values (`YES_AND_FIX`, `IGNORE`, `OFF`, `CLOUDFLARE_QUICK`, `HIGH`, …), adds `isAutoSync: false` and retires `execution.autoPull`/`autoPush` and the old `version` counter. A migration needs a commit: `--no-commit` invocations refuse it before writing. Unambiguous spelling mistakes in a current configuration are corrected in a `ptbk: Normalize project configuration` commit; collisions, unknown variants and inline secrets are reported for Fixer.
-   **Git synchronization.** `isAutoSync` (default off) synchronizes with the repository's existing origin and the branch the engine started on: a pull attempt every 60 seconds, before every task and authoring operation and before their commits (pre-commit attempts only fetch; integration follows after the local commit), and publication after commits. Remote changes are integrated with visible `ptbk: Merge origin/<branch> into <branch>` merge commits (never rebase, reset or force-push; no empty merges); uncommitted local edits of incoming files and running tasks defer integration; a conflict is aborted cleanly and handed to Fixer as an ordinary task. Failures back off and never stop local work. `--auto-sync`/`--no-auto-sync` override it per invocation (`--auto-pull`/`--auto-push` are aliases); `--no-commit` conflicts with it. The dashboards show a synchronization panel and **Synchronize now** (`G`) only while it is enabled.
-   **Init.** No check-command question: an existing real check is kept, a supplied `--check` is saved, otherwise `execution.check` gets the informational placeholder `echo "Configure project checks in ptbk.json execution.check"`, which is labelled as "real validation not configured" everywhere and never repaired as a failing check (`--defer-check` is a no-op). New **Automatic synchronization** step (default no): GitHub publication of a new private repository through the GitHub CLI login (public only when chosen), another origin URL, or reuse of an existing origin; publication failures are reported separately and do not block the local start (`--auto-sync`, `--sync-provider`, `--github-repository`, `--github-visibility`, `--origin-url`). New repositories start on `main`; `.env` is ignored; tools are saved through the shared tool operations; the initial browser must be usable.
-   **Fixer** is initialized as a general problem solver: `GOAL Solve problems and reduce the decisions the user needs to make.`, with `TEAM @User` and Expert; existing (customized) Fixer Books are kept.
-   **Windows installer.** `installer/windows/` contains a thin Inno Setup bootstrap (per user, no own elevation): it reuses compatible Node.js/npm/Git, installs missing ones from official distributions (winget, else checksum-verified downloads), installs the exact `ptbk` version globally, proposes `%USERPROFILE%\Promptbook`, creates an empty first-project folder (never reusing a nonempty one) and opens a PowerShell terminal running `ptbk init --path <folder>`. The Publish workflow builds it from the release tag, verifies it and attaches it with a SHA-256 checksum to the GitHub Release; the Check workflow validates the bootstrap on Windows.
-   Status, dashboards and the API show the tool inventory (enabled/usable/in use/retained), every named browser with per-browser recheck/retry/restart, the tool instance that served each run, and (when enabled) synchronization state. The control contract is now 3 (older clients view such engines through the engine's own installation).

## Release fix: hosted checks for 0.119.0-22

-   The **Check ptbk** matrix failed on every runner because new tests assumed that a repository created by the fixture starts on `main`; hosted Git defaults to `master`. ptbk itself was right (only a repository created by init is put on `main`; existing repositories keep their branch): the tests now read the actual branch, and a dedicated test proves that init creates `main` even when Git defaults to `master` and keeps an existing branch (`trunk`).
-   The Windows installer check failed to parse `bootstrap.ps1`: Windows PowerShell 5.1 reads a BOM-less script as ANSI, where an em dash contains a right double quotation mark that PowerShell treats as a string delimiter. The installer sources and the workflows' PowerShell steps are now pure ASCII (a test enforces it), the console-encoding switch tolerates a missing console, and the bootstrap merges the registry PATH into the current one instead of replacing it (keeping the Node.js selected by the launching environment). Inno Setup identifiers that shadowed built-ins were renamed.

## Release fix: Windows checks for 0.119.0-23

-   On Windows, the synchronization coordinator test failed because the runner's Git checks text files out with CRLF (`core.autocrlf`): it compared the merged file as checked out, and its clones, unlike other fixtures, did not pin `core.autocrlf=false`, so the coordinator's Git and the test's Git disagreed about line endings (a clean tree looked modified after an aborted conflicting merge). The test now compares committed content and pins the setting in its clones; the whole suite also passes under a Windows-like system Git configuration (`autocrlf=true`, default branch `master`).
-   The Windows installer reported the runner's working Node.js as "does not run": the bootstrap probed a tool with `Select-Object -First 1`, which stops the program before its exit code is recorded. The probe now collects the whole output, records the exit code explicitly and logs each probe to the bootstrap diagnostics. A new test runs the bootstrap in plan mode with every available PowerShell (Windows PowerShell 5.1 and PowerShell 7 on Windows, PowerShell 7 on the hosted Linux and macOS runners) and requires the present Node.js, npm and Git to be reused.
-   Folder names with `[` or `]` no longer confuse the bootstrap's "inside the projects folder" check (a plain prefix comparison instead of a wildcard match).
-   Release workflow hardening: the bootstrap logs are printed when an installer step fails; `npm.cmd` is called explicitly so the execution policy cannot block `npm.ps1`; the Inno Setup compiler is located wherever Chocolatey installed it; the post-publication installation retries while the registry propagates the new version; `gh` gets the repository explicitly.

## Release fix: Windows installer check for 0.119.0-24

-   The bootstrap now works on the hosted Windows runner (install, reuse and the refused nonempty folder all behaved as specified), but the step still failed: the GitHub runner ends every PowerShell step with `exit $LASTEXITCODE`, so the expected refusal (exit 4) became the step's own exit code. The steps that accept a nonzero exit code (the refusal, and an exit 3 from the handed-off `ptbk init`) now reset it after checking it. These steps were reproduced locally with the runner's exact wrapper before and after the fix.

## Release fix: Windows installer build for 0.119.0-25

-   The Inno Setup compiler rejected `VersionInfoProductVersion=0.119.0-25`: Windows version resources are numeric (`a.b.c.d`). The binary file and product versions now use the numeric form (`0.119.0.25`), while the release version text goes into `VersionInfoTextVersion` and `VersionInfoProductTextVersion`; a test guards both.

## Specification alignment: honest checks, Fixer policy, isolation and installer handoff

-   **Check placeholder is never a passed check.** The informational `execution.check` placeholder saved by init is no longer run as if it were validation: task execution, the pre-work check (`--check-before`) and `ptbk run` label it as "real automated validation is not configured" (trace event `check` with `placeholder: true`, `passed: null`), and agents are told that it proves nothing instead of "must pass". Real checks behave as before.
-   **Fixer's own Book governs consultation.** The project health check handed to Fixer no longer instructs it to "ask @User"; it consults its team as its own instructions direct, so a customized Fixer (all, some or no User consultation) is respected.
-   **Isolated tasks integrate with a visible merge.** `--isolate` no longer rebases the task's result onto a moved branch and fast-forwards: the original result commit is kept and joins the project branch through a `ptbk: Merge the isolated result of <task> into <branch>` merge commit (also when a fast-forward was possible), prepared in the worktree and rechecked when intervening commits changed the merged content. A conflict or failing recheck leaves the project branch untouched and the result on `ptbk/<run>`; the task is checkpointed ("waits for a visible merge", not a user question), an ordinary Fixer task is created to merge it, and the task completes without rerunning any model work once the branch is merged (by Fixer or by hand). Resuming an interrupted integration now integrates instead of claiming completion, local evidence written inside the worktree is moved to the project's `traces/` before the worktree is removed, and Teacher follow-ups of isolated work name the project's agent Book (not a path relative to the worktree). Maintenance work such as Fixer's merge is never itself isolated.
-   **Explicit destinations are confirmed, not re-chosen.** An interactive `ptbk init --path <folder>` (as launched by the Windows installer) no longer skips the destination silently: after the intent it shows the folder for confirmation (Yes, set it up here / No, cancel — nothing is changed) instead of offering another current-directory/subfolder choice. Single-choice questions now wrap instead of clipping long text such as paths.
-   **Failed tasks go to Fixer before anyone is asked.** In the ongoing agenda, a task that exhausts its attempt or technical-retry budget (or whose agent reports it blocked) is no longer turned straight into a "Retry or acknowledge?" question for the user. It is handed to the ordinary Fixer, which continues the same task record — its partial changes, trace directory and eventual single `ptbk: <task>` result commit (the body records "Completed by Fixer after <agent> could not: …") — for one bounded round of at most two attempts, with the failure and evidence in its prompt, consulting its team only as its own Book directs. Only when Fixer cannot resolve it either does Fixer (the agent that last handled it) ask how to continue in a recovery chat; Fixer's own failures, generated assignment/learning/discovery work and finite `ptbk run` (whose agent was chosen explicitly) keep the direct decision. A deliberate retry starts again with the task's own agent. The takeover is recorded as a `handed-over` trace event, and a resumed run's feedback is no longer labelled "Feedback from attempt 0".
-   **Searchable agent lists and catalogs.** "Choose another agent" in `ptbk chat` and in the terminal dashboard (`C`) now narrows as you type (case- and accent-insensitive; Backspace edits, Esc clears the filter before going back), and the dashboard's list scrolls within a bounded window instead of growing with the number of agents. The featured/More harness catalog of init (and the individual harness-update choice) filters the whole catalog the same way while Space still toggles, so large catalogs stay navigable without typing identifiers.

## Full browser access for agents

-   An agent that uses a browser tool now has **full access to that browser and its profile** — everything a person at that browser could do ([specification](../specs/cli/browser.md#full-access-for-agents)). Configuring the browser tool is the grant: agents no longer stop to ask for "computer control", never ask the user to enable or widen browser control and do not change the browser configuration to work around a tool. Task authority still decides consequential actions (posting, paying), and genuinely human-only steps (credentials, two-factor codes, CAPTCHAs) still go through a chat.
-   **Complete page reading.** `browser_read` shows open dialogs first and includes content inside open shadow roots (such as LinkedIn's post composer, which it previously missed) and same-origin frames; rich-text editors (`contenteditable`) and ARIA widgets are listed with their current values (secret fields masked), dialog and on-screen elements are numbered first.
-   **Trusted input, as from a person.** `browser_click` (by ref or viewport coordinates, right/double click, modifiers; refuses with the reason when another element covers the target, `force` clicks programmatically), `browser_hover`, `browser_scroll` and `browser_press_key` (keys and shortcuts; `Control+A` and other editing shortcuts also work on macOS). `browser_type` uses real keyboard input, so it works in rich-text editors (also in shadow DOM): multiline text, replace or append, and the element's resulting content is returned for verification; selects, checkboxes and special inputs are set to the given value.
-   **Tabs and navigation.** `browser_tabs` (list, new, select, close), `browser_navigate` (back, forward, reload) and `browser_open` for any URL (a scheme-less address opens like in the address bar) and optionally in a new tab. A tab the website opens becomes the current tab; closing it continues in another one, and the recording follows the tab the agent works in.
-   **Programmatic control.** `browser_upload` (file inputs and the file chooser a button opens), `browser_evaluate` (page JavaScript with top-level `await`; listed elements are `ptbkRef(n)`), `browser_cdp` (any DevTools protocol command for the page or the browser) and `browser_devtools_endpoint` (for the agent's own Playwright/Puppeteer scripts while its task holds the browser).
-   `browser_screenshot` returns the image to the model (MCP image content) with coordinate guidance, optionally of the full page; image data stays out of the readable `harness.log`. Headless browsers get a desktop-sized window (1280×900), so websites show their desktop layout.

## Self-naming terminal titles and safe terminal output

-   Interactive sessions name their terminal tab/window ([specification](../specs/cli/terminal-title.md)) with a standard OSC 0 title such as `📖 Promptbook · birds · Dashboard · Developer: Fix the feed`: project, mode (`Init`/`Setup`, `Dashboard`, `Foreground`, `Run`, `Chat`, `Plan`, `New task`, `Answer`, `Verify`, or `All engines` for `ptbk dashboard --global`) and the current context — the agent and task being worked on, `Needs you` while an agent waits for you, `Paused`/`Stopping`, `Blocked` or `Waiting for tools`. The title changes only when that context changes (task start or switch, opening a chat, attaching from the global dashboard), never per refresh. Works in Bash/Zsh terminals whose tabs show application titles; the OS process name is untouched. The VS Code integrated terminal receives the title but labels tabs with the process name (`node`) by default — set `"terminal.integrated.tabs.title": "${sequence}"` to see it; since VS Code ignores the title stack, ptbk clears its title there on exit instead of leaving a finished session named.
-   Titles are written only to an interactive, pretty TTY: never with `--raw`/`--no-ui`, `--non-interactive`, `--json`, redirected output, `TERM=dumb` or one-shot commands. Switch them off with `--no-terminal-title` or `PTBK_TERMINAL_TITLE=off` (`DISABLE_AUTO_TITLE=true`, the setting of users who manage titles themselves, is respected too; `PTBK_TERMINAL_TITLE=on` overrides it). The previous title is saved on the terminal's title stack and restored on exit where the terminal supports it; elsewhere the shell or terminal restores its own title.
-   Project, task, chat and agent names are sanitized for titles (escape sequences, control and bidirectional characters removed, line breaks flattened, length capped), so untrusted names cannot inject terminal commands or misleading multiline titles.
-   **Safe terminal output.** The terminal screens render untrusted text without its control sequences: a task, chat or agent name (or message) with an embedded escape sequence can no longer retitle, clear, reset or move the cursor of the terminal through the dashboard, chat, wizard or panel views, nor reach plain dashboard events (the UI's own colors and emphasis are kept).
-   **Leaving a dashboard is immediate.** Leaving an attached dashboard (`Q`, or Ctrl+C in raw mode) returns to the shell at once instead of waiting up to 20 seconds for the service's next update.

## Router, Tasker and one shared MODEL commitment

-   **One `MODEL` commitment for agents, tasks and chats** ([specification](../specs/book-language/commitments/model.md)). Each line is one alternative made of `harness=`, `model=`, `thinking=`, `provider=`, `origin=` and `runtime=` fields (`*` or an omitted field means any value; `runtime` is `default`, `official`, `local` or an endpoint URL). An agent's effective MODEL is the intersection along its `FROM` chain, a task has one MODEL and a chat uses its latest one. Invalid or impossible MODEL content is reported with its line (`ptbk lint`, the Book editor) and never guessed around. `TASK HARNESS`, `TASK MODEL` and `TASK THINKING LEVEL` are read as the former form of a task MODEL (with a warning); combining them with `MODEL` is an error.
-   **Router replaces Manager, and Tasker is a new core agent.** Router (`agents/.core/router.book`) chooses the responsible agent and specializes the task's MODEL in place within the agent's and the task's constraints, in the same assignment commit; earlier values stay only in Git history. Tasker (`agents/.core/tasker.book`) creates and manages tasks. Router's own MODEL is bootstrapped from the first usable harness and that plugin's defaults, so routing never depends on routing. A combination that cannot run (no agent or enabled harness satisfies it) is not retried silently: it becomes one ordinary Fixer repair task. Future, waiting and dependent tasks are routed early, after ready work, nearest first.
-   **Chats are routed on their first message.** The Router decision is committed chronologically as `Chat routing - <name>` (with `Chat-Model`/`Routed-By` trailers) before the agent replies, and later messages reuse the recorded MODEL. Chats, including this routing, stay available while the engine is paused.
-   **Plugins own model defaults; tools own endpoints.** Each harness plugin declares its default model, default thinking level, whether its model catalog is complete, and the endpoints it supports. A harness tool now records only connection, authentication and endpoint (`baseUrl`: `OFFICIAL`, `LOCAL` or a URL; `ptbk tool add|edit … --base-url`, the Endpoint field of the tool forms); its former `model`, `thinkingLevel` and `models` fields and `--model`/`--thinking-level`/`--models`/`--clear-model` are gone. The `routing.harness`, `routing.model`, `routing.thinkingLevel` and `routing.preferences` settings and the legacy `PTBK_*` environment fallbacks were removed (`routing.defaultAgent` stays); stale values are reported instead of applied.
-   **Fixer asks before changing explicit requirements.** Fixer's default RULE now asks the user before a repair would alter their explicit intent.
-   **One migration of configuration and Books.** Configuration steps and Book steps run through one coordinator against one project version, and each pass produces one `Migrate project from X to Y` commit (a dirty affected Book is refused before anything is written; a failed pass restores every file). The 0.119.0-32 step converts Manager into Router (keeping its customizations and renaming references), adds Router's bootstrap MODEL and Tasker, turns former task execution controls into `MODEL`, and moves removed routing and tool model settings out of `ptbk.json`. The historical 0.119.0-22 step keeps per-tool model fields for this conversion instead of dropping them.

## Dashboard navigation and shared Book editing

-   **Separate Agents, Chats and Tasks panels.** The terminal dashboard shows agents (with core agents and the engine-owned Expert), chats and tasks as separate panels instead of one queue. Arrow keys move focus between panels spatially without enlarging them, Enter drills into the focused panel, Escape goes back, and Escape at the root closes only this viewer (the engine keeps running). The Tasks view lists the complete inventory — including completed and historical work — in a smart order (current decisions, coming up soon, recent results, distant future, old history; recurring and higher-priority work first), with `S` to change the sort field, `D` to reverse it, circular `↑↓` navigation, details on Enter and `T` to talk to Tasker. Sorting is viewer-local and never changes scheduling.
-   **Book source editing.** `E` opens the real source of the focused agent, task or chat in a full-screen editor where Enter inserts a line and Ctrl+S saves without closing (`Edit <kind> - <name>` commit). Saving is never refused for problematic content: detected problems are shown with their lines, and Fixer gets an ordinary repair task (pending while the engine is paused). Stale revisions are reported as conflicts, a task being executed is protected, Expert is shown read-only, and leaving keeps an unsaved draft. Pasted images and files become project assets next to the Book. The HTTP API offers the same operations (`GET /api/tasks`, `GET /api/books`, `POST /api/books`).
-   **One rich input everywhere.** Init's intent, chat messages and Book editing share one implementation of multiline editing, paste, attachments and tokens: Ctrl+V pastes text, images or documents from the clipboard; long pastes become `[Pasted text #1, 12,400 characters]` tokens that can be inspected, expanded with Ctrl+T or removed; Shift+Enter (where the terminal distinguishes it), Ctrl+J or Alt+Enter insert a newline in flow inputs, where Enter submits. Chat attachments are saved under `chats/_assets/`.

## Command entry aligned with the dashboard

-   **`ptbk run` was removed**, together with `--limit` and `--no-auto`; `ptbk run` now explains that `ptbk start` operates the ongoing engine. Bounded work is described as ordinary tasks.
-   **Bare `ptbk` offers actions.** In an interactive terminal it shows **Initialize project**, **Start engine** and **Open dashboard** with the version and current project; choosing one runs that command, and cancelling starts nothing. Redirected or noninteractive invocation still prints technical help.
-   **`ptbk about`** is a compact product box rather than a command reference: the shared product introduction, the actual engine version and installation, the website and GitHub. Raw output keeps the same copy and facts as plain text.
-   **Init hands off to the dashboard.** After a confirmed background start, interactive init shows a short countdown (Enter opens now, Esc or Ctrl+C skips) and then attaches the ordinary dashboard to the service that was just started, without another start or worker; leaving it keeps the engine running. Raw and noninteractive init return directly. An empty harness selection is warned about visibly (no model work can run and Router gets no concrete initial MODEL) and needs a second Enter to confirm.

## Book language extension built with the engine

- The existing `Promptbook.book-extension` now lives in `extensions/vscode` in this repository. Syntax highlighting, completion, hover, diagnostics, outline, folding and reference navigation use the current engine parser and vocabulary. Historical BookC previews remain read-only.
- Normal builds stage the extension; `npm run package:vscode` creates a versioned VSIX and checksum. The Marketplace version derives automatically from the engine version while remaining newer than the legacy 1.x releases.
- CI checks the extension, and every official engine release attaches its matching VSIX/checksum and publishes the existing Marketplace listing from the same release tag, using Trusted Publishing or the repository’s VSCE credential.

## Practical CLI release-video preparation

- Added a separate production status for the owner's requested practical CLI video for 0.119.0-47, preserving both existing videos and the original brief. Recorded the rejected ElevenLabs owner login and protected Wallet request; the exact requested voice remains unverified, with no new media or publication.
- Expose `wallet@1` to the Promptbook App over the real encrypted Wallet. Add, update and remove logins with strict validation, permissions and fresh step-up; return only account metadata, never passwords or additional field values. Seen and reject operations check the current request step, and saving reports the waiting requests it actually resolved. Updating a missing record returns not-found instead of silently adding another login.

- Expose read-only `tasks@1` to the Promptbook App using the scheduler's real definitions and readiness. Include ordinary and engine-owned tasks, filters and pagination, parents, prerequisites, cycles, notes, directed Book links and retained run/completion evidence. Emit content-free task change hints; permissions and strict contract schemas guard every read, and no task route mutates a Book or starts work.

- Keep one task occurrence when the same run checkpoints and resumes, prefer its current active state, and retain links to legacy Markdown tasks and task origins.

- App member-access state now preserves legacy owner credentials while serializing durable approval, removal,
  invitation and role transitions; failed writes cannot silently grant access and ticket/poll secrets stay hashed.
- Complete dashboard access requests and member management: real passkey joining and consumable engine invitations, step-up protected approvals/roles/removals, persistent heartbeat v2 acknowledgments and verified dashboard revocations. Preserve existing owners, protect the last owner and recheck authority against concurrent revocation.
- Preserve structured, redacted tool/reasoning steps with chat progress in `.book`, recover older progress, and announce working agents before routing begins (ENG-119).
- Update the App contracts and serve chat phases, saved/live steps, working authors, task cards and chronological task links consistently in lists and details. Add idempotent retry of automatic chat rechecks and content-free activity hints with a trailing step wake (ENG-119).
- Add a real App access conformance target independent of the project scheduler; the pinned platform's 15 member-access checks pass without skips.
- Admit local inference against the runtime's actual capacity across engines and installations (LM07): one request per model by default, `OLLAMA_NUM_PARALLEL` where the engine environment sets it, and a different model only when the known weights fit the host's inference memory. Requests wait in arrival order with the reason and the uses they wait for shown in the task/chat activity, the Harnesses session state and `ptbk tool runtime <name> status`. A turn waiting for a bridged tool or a nested TEAM consultation yields its capacity, so a single-slot runtime completes nested advice instead of deadlocking, and the resumed parent continues before newer work. Idle sessions, ended turns and crashed engines hold no capacity, and a cancelled wait withdraws itself. The Local models views show the applied capacity estimate.
- Keep a host-level record of every local model download outside project Git (LM08). A download that is interrupted by a crash or shutdown, cancelled or not confirmed by the runtime stays visible with its real progress and cause in `ptbk tool runtime <name> status`, the terminal Local models page and the browser dashboard, and is never shown as installed. Downloading it again resumes from the runtime's partial data (the terminal's D offers it first, the browser offers **Resume download**), and the record disappears once the runtime lists the model.
- Harness helper calls hold the configuration revision they acquired, like chat replies, consultations and tasks: Router's chat routing, the project brief, attention relevance checks and Fixer's one-time code search. Changing such a harness meanwhile needs `--force`, and the old revision stays visible as retained by that call, with its actual type, variant and owner, until the call ends.
- A chat whose first message is spoken to a native voice frontend now resolves and records its MODEL like a typed one: the agent's fully specified choice is reused, otherwise Router fills the missing constraints in one bounded consultation, and the MODEL is saved between the first User message and the first spoken reply. The realtime voice model never stands in for the chat's backing MODEL.
- A message typed into a chat during a live voice call no longer gets an extra written reply now and then: when two chat updates overlapped, the second could decide before the voice call had taken the message.

- Speed up releases by preparing each tag independently, publishing the already verified macOS installers, and keeping npm latest from moving backwards when releases finish out of order.
- Validate and save agent Books from the paired App, with revision history and protection against overwriting a newer edit. Engine-owned agents stay read-only, and the same project Book writer handles authorized saves.

- Manage named AI harness connections in App settings after initialization, with supported installation, verification, live activation, rename, order and safe removal. Do not reopen onboarding.

- Add `npm run release:update-local` and run it at the end of the VS Code pre-release terminal: wait until npm serves the released version, then update every Promptbook engine running on the releasing computer through its own self-update (active work finishes first, manual pauses are kept) and restart pending initializations.
- Finish local desktop releases without manual workarounds (`npm run release:update-local:all`): Windows system variables are found in every letter case, the Electron client and its installer no longer inherit `NODE_OPTIONS`, and an installation whose preparation was interrupted is completed once from the installed files. Success still requires the desktop, the managed CLI and the desktop runtime to report the released version.

- Release the macOS and Windows desktop installers again: the desktop UI build reads the now public `webgptorg/app` without the personal `PROMPTBOOK_APP_READ_TOKEN`, whose expiry failed every release from 0.120.0-22 to 0.120.0-32.
- Add the capability-gated project Browser page: private manual tabs in enabled browser profiles, public HTTPS navigation checks, existing live clipboard transport, and explicit exact-origin Wallet fill/save actions. These navigation checks are not a network sandbox.

- Fix the Windows installer for users without administrator rights: Inno Setup 6.7 passed its RedirectionGuard mitigation on to the bootstrap, so Windows refused the junctions of the managed `ptbk` launcher and the setup ended with "ptbk.cmd reports ''". A failed `ptbk` check now records the exit code, output and error output without credentials. Setup and Uninstall enable RedirectionGuard themselves whenever they run with administrator rights, the only case in which it protects something; an elevated Setup opens the desktop as the signed-in user and replaces launcher targets it must not follow. The release check installs Promptbook as a real Windows user without administrator rights.
