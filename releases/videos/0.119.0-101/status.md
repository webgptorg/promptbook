# 0.119.0-101 discovery status

State: production blocked on authenticated access to the authorized ElevenLabs voice. No video upload or publication is recorded for this version.

## Recovery check - 2026-12-15

- Reopened https://elevenlabs.io/app/sign-in following the owner's feedback that a login was added to Wallet. Wallet found two saved site logins. Selected the previously verified owner account `me@pavolhejny.com`; Wallet reported that ElevenLabs rejected it.
- Checked provider alternatives without creating an account or granting permissions. Google returned `Unable to sign in`. Apple reached `appleid.apple.com`; Wallet had no applicable login there and credentials from its related Apple Store entry were not transferred. ElevenLabs SSO returned `SSO is not configured for this account`.
- Community consultation confirmed no recorded access resolution or usable narration; the authorized voice remains exactly `Pavol Hejny 20206`, with stable voice ID and availability still unverified. Preserve its existing protected access request `bd226af120`; do not substitute a voice.
- Updated the existing logical login action `act-nukmn4sxw6` with the observed failed recovery. See `actions/2026-11-23-release-video-0-119-0-101/2026-11-23-1651-sign-in-with-saved-wallet-login-elevenlabs.md`.
- Inspected the immutable diff `v0.119.0-98..v0.119.0-101`: implementation adds local license-usage diagnostics in `src/app/license-usage.ts`, exposed through the App connection view. This is source inspection only; no released CLI demonstration or footage was produced in this recovery attempt.
- Studio content and watch-page verification have not been performed in this attempt. Before any future upload, repeat the complete duplicate audit and verify the personal channel ID. No publication, processing, playback-quality or copyright-check claim is made.

- Owning task: {Publish the Promptbook 0.119.0-101 release video — 2026-11-23 14:23:52}, tasks/2026-11-23-release-video-0-119-0-101.book. Reuse this task in pending, failed or waiting states.
- Registry check: 2026-11-23T13:18:13.064Z, https://registry.npmjs.org/ptbk; all 927 published versions retained for semantic ordering and predecessor selection.
- Exact metadata: https://registry.npmjs.org/ptbk/0.119.0-101, HTTP 200, version and gitHead verified.
- Published: 2026-11-13T21:40:26.741Z.
- npm gitHead: c937efee2233d3762a357e0eb3d5024061363269; matches local git rev-parse 'v0.119.0-101^{commit}'.
- Preceding published version: 0.119.0-98.
- Tarball integrity: sha512-WnVjwM7nDuV2pWtKR5SZhF14Cjbss0rIoxJR7RT+2sXcys3CAm4SRa6ESXPEKHLtCwpQGNUResn+J7HUazpyCw==.
- Duplicate audit: all task Books and action records scanned, excluding embedded .methodology snapshots. No existing task or action matched this exact version; its status file did not exist. Full compact evidence: ../discovery-2026-11-23.json.
- Authorization: {Chatter: After each version, publish a video on my personal YouTube a — 2026-11-01 02:24:36} and {Create a release video agent and publish YouTube videos from version 0.119.0-45 — 2026-11-01 02:25:03}. Later practical CLI/voice brief: {Chatter: Youtube videa maji ukazovat pouziti ptbk v CLI, ne teoretick — 2026-11-02 16:22:23}.
- Preserve the Community practical-video task and its unresolved ElevenLabs Wallet request; coordinate existing work rather than bypassing the blocker.
- Preserve existing successful publications 0.119.0-45 (lMl8T_zR2hs) and 0.119.0-47 (jdSEZ5OJEho); neither was queued again.
- Target personal channel: Pavol Hejný, UCH76EQk6XKI6WF7k_Pdh2GA (@ptbkio). Studio was not inspected in discovery; production must inspect complete remote content and verify the stable channel ID before upload.
- Video ID, canonical URL, actual visibility, processing state, playback quality and external-action receipt: none recorded for this version. This local queue record is not a remote acknowledgement.
