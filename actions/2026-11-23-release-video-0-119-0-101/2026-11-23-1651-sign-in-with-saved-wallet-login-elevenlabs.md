# Sign in with saved Wallet login · ElevenLabs

- **Outcome:** failed
- **Impact:** 1
- **Action time:** 2026-11-23T16:51:22+01:00
- **Recorded:** 2026-12-15T20:54:55+01:00
- **Attempts:** 5
- **Agent:** Release Video
- **Task:** Publish the Promptbook 0.119.0-101 release video — 2026-11-23 14:23:52
- **Task source:** tasks/2026-11-23-release-video-0-119-0-101.book (revision 6a33238fa15a)
- **Service:** ElevenLabs
- **Account:** Owner account with Pavol Hejny 20206 voice
- **Target:** https://elevenlabs.io/app/sign-in
- **External reference:** Wallet request bd226af120
- **Evidence:** traces/2026-11-23-release-video-0-119-0-101/
- **Harness session:** hs-mxhpglz4-3p
- **Action ID:** act-nukmn4sxw6

## What was sent or changed

Authenticate the existing owner account for authorized release narration.

## Observed outcome

2026-12-15: Reopened ElevenLabs sign-in per owner feedback. Wallet found two logins; selected previously verified owner me@pavolhejny.com and direct password attempt was rejected. Google route returned Unable to sign in; Apple route reached verified appleid.apple.com, where Wallet had no applicable login (related Apple Store login not transferred). ElevenLabs SSO explicitly reported SSO is not configured for this account. No authenticated session or narration was obtained.

## Impact

1, the estimated consequence if the action succeeds, whatever its outcome.

Reason: Creates an authenticated session for existing authorized voice production; no publication or purchase.

Methodology:

- Local Book agents/.core/adam.book (Adam): revision 4252ed7ee50048499e244bc8adde1e283da2fe73
- Local Book agents/release-video.book (Release Video): revision 8d446daae4587c316bddd70dd8abc58d5a1290ac

## History

- 2026-11-23T16:51:22+01:00 — intent recorded before the request (attempt v6s9vjgj7z-a1)
- 2026-11-23T16:51:38+01:00 — failed: Wallet selected owner account me@pavolhejny.com from two saved ElevenLabs accounts. ElevenLabs rejected that saved login; Wallet opened protected correction request 9f533e33ea. No authenticated sessio (attempt v6s9vjgj7z-a1)
- 2026-11-23T16:53:30+01:00 — another attempt of the same action begun (attempt v6s9vjgj7z-a1)
- 2026-11-23T16:53:49+01:00 — failed: Reopened ElevenLabs sign-in. Wallet reported two saved accounts; selected owner me@pavolhejny.com. wallet_login reports that the saved owner login was rejected and created protected correction request (attempt v6s9vjgj7z-a1)
- 2026-11-24T09:28:12+01:00 — another attempt of the same action begun (attempt v6s9vjgj7z-a1)
- 2026-11-24T09:28:21+01:00 — failed: Reopened ElevenLabs sign-in after the owner's Wallet update and called wallet_login for me@pavolhejny.com. Wallet reports the saved login was rejected and opened protected correction request bd226af12 (attempt v6s9vjgj7z-a1)
- 2026-12-10T16:24:33+01:00 — another attempt of the same action begun (attempt cjs927rcaz-a1)
- 2026-12-10T16:24:39+01:00 — failed: 2026-12-10: ElevenLabs home redirected to sign-in. wallet_accounts confirmed owner me@pavolhejny.com; wallet_login reported that the saved owner login was rejected and retained protected correction re (attempt cjs927rcaz-a1)
- 2026-12-15T20:51:22+01:00 — another attempt of the same action begun (attempt cjs927rcaz-a1)
- 2026-12-15T20:54:55+01:00 — failed: 2026-12-15: Reopened ElevenLabs sign-in per owner feedback. Wallet found two logins; selected previously verified owner me@pavolhejny.com and direct password attempt was rejected. Google route returne (attempt cjs927rcaz-a1)
