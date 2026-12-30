# GitHub Actions checks and publication

[Main specification](../_main.md) · [Operational quality](operations.md) · [Installation](installation.md) · [Windows installer](windows-installer.md)

The official repository's **Check ptbk** and **Publish ptbk** GitHub Actions workflows are expected to pass for their applicable commits and releases. For a release, the full Check matrix runs within Publish ptbk against the exact tagged commit. Passing local checks is useful evidence; completion also requires successful hosted checks for the exact source being accepted or released. A required job that fails, is cancelled or is skipped does not satisfy this requirement.

## Check workflow

Check branch pushes and pull requests with a frozen dependency installation and the complete project check command on Linux (Node 22 and 24) and Windows (Node 24). The full matrix, required for every release, covers Node 22 and 24 on Linux and Node 24 on macOS and Windows plus the desktop installer checks, including type checking, behavioral fixtures and disposable local/global package installation checks; it runs for each release tag and on manual dispatch. GitHub's free plan runs 20 jobs at a time for the whole organization, so the full matrix on every push queued release checks behind feature branches for hours, and the release matrix stays small enough to start without waiting for pull-request checks. A version commit does not repeat the Android branch check. A failure in any required matrix job fails the workflow. Keep the other matrix jobs running so their diagnostics remain available. A branch has one check at a time: a newer push, or the pull request of that branch, cancels its superseded check so release checks are not left waiting for runners; a verified version push with an exact matching tag leaves validation to that tag's workflow, without duplicating the branch check.

Fixtures preserve the runner's tools and environment, handle canonical paths and platform path conventions, and provide their own Git identity and provider substitutes. They pass on a clean runner without a configured global Git author or signing identity. Await owned background work and close runtime resources before removing fixture projects. Observe the actual completion boundary with bounded waits. Fix failures and races without weakening assertions, removing required platform coverage or bypassing validation.

Deterministic local-model setup fixtures control hardware/capacity discovery as well as runtime, model and harness responses. The successful local-only init fixture supplies a coherent sufficient-capacity case, independent of the hosted runner's RAM or concurrent load; separate insufficient-capacity fixtures verify the honest setup failure and untouched destination. Do not remove the product's memory check, silently select a hosted fallback or require a real multi-gigabyte model download to make these fixtures pass. These substitutes verify orchestration only: real platform/model capability acceptance still requires the [functional verification](local-models-setup.md#bounded-functional-verification) of the actual advertised combination.

Reviewed planning saves produce their scoped [automatic Git](git-persistence.md#commit-messages-and-history) commit on every supported platform, including nested task paths and paths with spaces. Check fixtures inspect the committed contents and preserve unrelated work. A written file without the required commit is pending persistence and fails acceptance. Real browser checks allow bounded startup under runner load and retain actionable, redacted startup failure evidence.

Run the focused real-browser checks (`npm run test:browser`) on Windows and macOS with Node 24. They explicitly enable the native browser cases that the broad CI suite otherwise skips; a missing browser fails this check. Cover full browser interaction, shared process lifetime, Wallet one-time-code entry and device-approval sign-in. Deterministic startup fixtures also cover delayed discovery, transient readiness failures, exhausted recovery, child cleanup and redacted diagnostics.

## Publish workflow

Run `npm ci` after pulling dependency changes, commit the release changes, then run `npm run prerelease` (an alias for `npm run release:prerelease`). The version hooks run a fast local gate (`npm run check:release`: type checks, build and release validation, about a minute) instead of repeating the complete suite, which the hosted check of the exact tagged commit runs before anything is published. They refuse a commit whose hosted engine check already failed (`PTBK_RELEASE_IGNORE_FAILED_CHECK=1` overrides), then create the version commit and immutable `v` tag and push both together to trigger publication. `npm run check:full` stays available for a complete local run.

GitHub Actions must be enabled for this repository by the organization as well as the repository. Its allowed-actions policy must permit the GitHub-owned `actions/checkout`, `actions/setup-node`, `actions/upload-artifact` and `actions/setup-java`, plus the pinned `android-actions/setup-android` used by the Android jobs. A policy rejection during job setup is an infrastructure failure, even when earlier validation jobs passed; restore the policy and retry the failed jobs against the same tag. Repository settings cannot override an organization-level disablement.

For an authorized release tag or manual dispatch in the official repository, validate the exact immutable tag across the complete check matrix before uploading the single `ptbk` package. Engine validation must pass before publishing. Failed desktop checks leave the full release incomplete even when the independently validated engine can be published. Different tags can validate and prepare their private candidates at the same time. Only registry jobs serialize writes to the same registry. In the npm job, read the current default from the public registry before writing and verify it before releasing the slot. A version that finishes after a newer default is available by exact version, under the archive tag when first published, without moving latest backwards.

Successful publication means the tagged version, matching manifest/lockfile and distributable are validated, npm accepts the package with provenance, and bounded public-registry verification confirms the expected version, tarball integrity and default installation channel. Disposable local and global installs must report the released version. Verify unversioned installs for the default and version-pinned installs for an older publication that did not move latest. The same version's Windows installer and both macOS DMGs must also be built, verified and downloadable from its GitHub Release. Required check and publication jobs finish successfully and retain actionable diagnostics for failures.

### Publish and update this development computer

On Windows x64, with the ordinary per-user desktop already installed, run:

```sh
npm run release:prerelease:local
```

This pulls and installs dependencies, checks that the authenticated GitHub CLI can read the existing App release workflows, then bumps and pushes the prerelease using the ordinary version hooks. The local and web phases proceed independently:

- Local: wait for npm publication and the existing safe local engine updates, then wait for the matching Windows installer and SHA-256 on GitHub Releases. The desktop embeds the App main bundle captured during the release build. Verify the installer, close only the installed Electron client using its existing client-only quit command, install without opening project setup, verify the packaged desktop, managed launcher and desktop runtime, and reopen the client if previously running.
- Web: resolve current `webgptorg/app` main, require its exact successful push CI, explicitly dispatch `ui-staging.yml` with `dry_run=false` and `deploy-dashboard.yml` on main. The former publishes and verifies the signed UI at `ui.ptbk.link` for engines accessed over Relay; the latter deploys and smoke-tests the staging Worker serving `app.ptbk.io`. Verify the returned run IDs and the actual publish/deploy and smoke-test steps, not merely an overall green or skipped workflow. Existing GitHub Actions environment approvals, `UI_STAGING_AUTO` and `DASHBOARD_CI_DEPLOY`, signing, provenance, revocation and release delay rules are unchanged. No relay server restart is needed. Engines on automatic UI updates adopt the new verified bundle on their normal check and safety delay; pinned/manual UI policies are not overridden.

The two paths report their results independently. A failed web release does not prevent local engine/desktop updates; both must pass for the combined command to succeed. The local command requires GitHub CLI authentication with Actions write access to `webgptorg/app`. Cloud credentials and release keys stay in the existing protected Actions environments. Receipt files under Git's private metadata directory record exact workflow run IDs by engine version and App commit, so retrying the same release resumes queued/running runs, reuses verified successful runs and redispatches failed ones only. If App main advances, retry against its new head; the existing signed workflow refuses superseded or untested commits.

If publication or an installation fails after the version has been bumped, retry `npm run release:update-local:all` from that version checkout without bumping again. `npm run release:publish-app` publishes just the web phases, without touching engines or the desktop. The existing `npm run release:update-local` still updates just the engine. Automatic native desktop installation is limited to Windows x64 using the standard per-user installation; macOS continues to use the documented DMG upgrade procedure.

### Additional Windows release artifact

Automatically produce the [Windows installer](windows-installer.md) as an additional output of the ordinary versioned release build, alongside the existing package publication. Every newly published version receives it, including published prereleases with their corresponding release/channel labelling. Preserve existing npm distribution, provenance, validation and channel behavior; the installer neither replaces those outputs nor promotes a prerelease to stable. No separate manual packaging/upload step or second version source is allowed.

Build from the same immutable tag and derive the installer's advertised/target package version from the validated release version. Before publication, build and test against that exact package candidate rather than an unrelated registry latest. Keep public-registry-dependent verification after the corresponding package becomes available.

The matching GitHub Release contains a usable `.exe` or `.msi` asset with version/platform-identifying metadata or filename and a published integrity checksum. Verify the actual downloadable asset and its integrity, not just a temporary CI artifact or successful upload response. Its normal installation must obtain and report the exact published `ptbk` version. Release descriptions distinguish installation of the bootstrap prerequisites from subsequent CLI project initialization.

Required Windows installer checks cover a disposable clean supported environment without Node.js/npm/Git, compatible preinstalled prerequisites, a partial installation, repeated setup, preservation of project paths and the boundary between installation and the first desktop launch. A hosted runner with all tools preinstalled does not by itself prove the clean-machine path. Isolate these checks instead of removing the shared runner's tools. Use controlled project/provider substitutes so validating handoff does not require real user credentials or paid agent work. Retain useful diagnostics and run the installer-specific acceptance outcomes without weakening the existing cross-platform package matrix.

### Additional macOS release artifacts

Build one final drag-to-Applications DMG per architecture on native Apple Silicon and Intel runners during the tagged desktop check. Both DMGs include the tagged engine and a matching native Node.js and npm runtime. Resolve App main once when compiling the shared desktop UI for the candidate, and use that pinned bundle in all its installers. Keep the native desktop dependencies out of the npm package.

Before uploading, mount each DMG, copy its application and check the bundled CLI version and architecture, npm, the real Electron PTY and shared client behavior. Upload both DMGs with architecture and version in their filenames and a separate SHA-256 for each. Promote the exact files that passed both native smoke tests, without a second package build. Download and verify each published asset against its checksum. Manual full checks still exercise both architectures without using release signing credentials.

With Apple credentials, macOS releases use Developer ID signing and Apple notarization with stapled tickets. When all Apple credentials are absent, a release (stable or prerelease) uses a clearly labelled `-unsigned.dmg` with an ad-hoc signature. An incomplete signing configuration or failed signing or notarization fails the macOS job.

### Additional Android release artifact

Releases no longer publish the Android APK: the release job is commented out in `.github/workflows/publish.yml` and the Android app is not released anymore. The rest of this section describes the paused artifact.

Build an ARM64 APK with the exact tagged engine, the Android runtime prerequisites and the app-protected Android WebView of the shared graphical dashboard. Publish the signed APK and its SHA-256 checksum as assets on the same release. With no persistent signing key, use a clearly labelled preview signed for that build. Installing an update over an existing copy requires the same signing identity.

Check the APK signature, embedded version and native architecture. On branch changes, test the installed Android app in an emulator, including the real local engine, the setup Git commit, WebView access and the engine remaining available after the app goes to the background. The [Android installation guide](../../apps/android/README.md) describes the preview scope and signing setup.

### Partial publication and retries

A missing, corrupt, mismatched or unverified installer means the combined release is incomplete even when npm publication succeeded. Report each output separately; do not mark the release successful or silently skip the installer job. Likewise, an uploaded installer does not compensate for a failed/unavailable npm publication.

Retry a temporary infrastructure failure against the same tag only when its source is still valid. Reuse and verify already-published matching package/assets rather than republish the same npm version or overwrite a different existing artifact. Retry the missing/failed stage and its verification without moving the tag. A code or test fix follows the ordinary commit process and requires a new version/tag; preserve existing release tags and published versions. Recheck that new tag before publishing it.

When reporting a GitHub Actions fix, identify the failing jobs and cause, verify the corrected behavior locally, and distinguish that evidence from hosted results. Until the corrected source has passed the required hosted jobs, report hosted verification as pending; an older successful run or a local pass cannot stand in for it.

### Optional desktop payload

The Windows installer includes the matching [desktop client](desktop.md) as a default-selected component. Derive its packaged version from the root release manifest, keep its dependencies outside the npm engine package, rebuild/package its native PTY for the Electron ABI and run Windows checks against the actual packaged executable. Exercise two windows, the embedded native CLI, graphical init cancellation and engine survival after clients close, with deterministic fixture harnesses. Package the external-Node controller adapter outside the Electron archive so system Node can execute it. CLI-only bootstrap checks remain independent.
