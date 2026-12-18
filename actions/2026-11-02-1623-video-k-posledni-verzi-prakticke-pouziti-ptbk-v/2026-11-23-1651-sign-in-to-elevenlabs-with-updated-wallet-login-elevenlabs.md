# Sign in to ElevenLabs with updated Wallet login · ElevenLabs

- **Outcome:** failed
- **Impact:** 1
- **Action time:** 2026-11-23T16:51:27+01:00
- **Recorded:** 2026-12-15T20:54:02+01:00
- **Related action:** act-ybqxcf8jkq
- **Attempts:** 5
- **Agent:** Community
- **Task:** Video k poslední verzi: praktické použití ptbk v CLI s hlasem Pavola — 2026-11-02 16:23:38
- **Task source:** tasks/2026-11-02-1623-video-k-posledni-verzi-prakticke-pouziti-ptbk-v.book (revision 506ba578f315)
- **Service:** ElevenLabs
- **Target:** https://elevenlabs.io/app/sign-in
- **Evidence:** traces/2026-11-02-1623-video-k-posledni-verzi-prakticke-pouziti-ptbk-v/
- **Harness session:** hs-mxhov85o-3n
- **Action ID:** act-6sshc9b2wc

## What was sent or changed

_Not described by the agent._

## Observed outcome

2026-12-15: ElevenLabs direct Wallet login for me@pavolhejny.com was rejected: No user is found with these credentials. Official Google route reached accounts.google.com and was rejected as browser/app may not be secure. Official Apple route reached appleid.apple.com; Wallet has no applicable login on that origin. No authenticated ElevenLabs session or voice access observed.

## Impact

1, the estimated consequence if the action succeeds, whatever its outcome.

Reason: Owner-authorized session access for one narration; no publication or account configuration change.

Methodology:

- Local Book agents/.core/adam.book (Adam): revision 4252ed7ee50048499e244bc8adde1e283da2fe73
- Local Book agents/community.book (Community): revision fd5b4286a3e824a4fcfacd89bec15898c8fbbae4

## History

- 2026-11-23T16:51:27+01:00 — intent recorded before the request (attempt zabjrxxggq-a1)
- 2026-11-23T16:51:38+01:00 — failed: Wallet selected owner account me@pavolhejny.com; ElevenLabs rejected saved login. Protected Wallet request 9f533e33ea created. No authenticated session or voice verification. (attempt zabjrxxggq-a1)
- 2026-11-23T16:53:26+01:00 — another attempt of the same action begun (attempt zabjrxxggq-a1)
- 2026-11-23T16:53:49+01:00 — failed: Opened ElevenLabs sign-in again and selected the owner's saved login me@pavolhejny.com after Wallet reported two accounts. wallet_login reports that ElevenLabs rejected the saved login and created pro (attempt zabjrxxggq-a1)
- 2026-11-24T09:28:09+01:00 — another attempt of the same action begun (attempt zabjrxxggq-a1)
- 2026-11-24T09:28:28+01:00 — failed: 2026-11-24: Reopened ElevenLabs sign-in and retried wallet_login for me@pavolhejny.com following owner feedback. Wallet reported that ElevenLabs rejected the saved owner login and created protected co (attempt zabjrxxggq-a1)
- 2026-12-10T16:06:47+01:00 — another attempt of the same action begun (attempt cv7tp26c2r-a1)
- 2026-12-10T16:07:01+01:00 — failed: 2026-12-10: ElevenLabs voice-library redirected to sign-in. wallet_login for owner me@pavolhejny.com reported the saved login rejected; protected Wallet request bd226af120 remains required. No authent (attempt cv7tp26c2r-a1)
- 2026-12-15T20:51:11+01:00 — another attempt of the same action begun (attempt cv7tp26c2r-a1)
- 2026-12-15T20:54:02+01:00 — failed: 2026-12-15: ElevenLabs direct Wallet login for me@pavolhejny.com was rejected: No user is found with these credentials. Official Google route reached accounts.google.com and was rejected as browser/ap (attempt cv7tp26c2r-a1)
