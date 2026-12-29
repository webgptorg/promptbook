# Promptbook Windows Server deployment (opt-in)

The default Windows installation starts at user sign-in. Use this alternative only for a server that must
make an already initialized project available at boot before anyone signs in. It installs a real SCM service;
the existing Promptbook daemon supervisor stays responsible for worker restarts. No IIS site, application pool,
TCP or HTTP binding, port reservation, certificate, firewall setting or unrelated service is changed.

## Prerequisites

- 64-bit Windows Server with PowerShell 5.1 and .NET Framework 4.x (including its C# compiler).
- A dedicated non-administrator local or domain user, not LocalSystem, LocalService, NetworkService, an IIS
  application pool identity or an interactive administrator. Verify effective group membership (including nested
  domain groups), grant **Log on as a service** and ensure local/domain policy does not deny it. Use one dedicated
  identity per deployment; do not share its browsers/Wallet with unrelated projects.
- A local project, supported Node executable, stable ptbk installation, Git and any required tools accessible to that
  identity; grant only required NTFS permissions. Keep other users from reading private runtime records or Wallet
  material. Do not locate the installation or project under IIS's document root.
- Initialize the project, authenticate supported headless harnesses and establish its host-protected Wallet as the
  service account. Run ptbk start --paused, then ptbk stop and confirm that it is stopped. The saved launch must be
  persistent, with the intended installation, profile and discovery paths. Never clone another account's Wallet,
  paste API keys into the service definition, or run interactive desktop/UI automation in session 0.
- If migrating from sign-in startup, sign out the dedicated user after stopping the project and before installation.
  The service removes that account's previous per-project Startup registration when it first becomes ready.

## Install

Open elevated **64-bit Windows PowerShell** from a trusted source checkout (deploy/windows) or the installed engine's
dist/windows-service directory. The SCM credential is passed as a PSCredential to Windows, not written to the project,
configuration file, command line or service logs.

    .\Install-Service.ps1 -ProjectPath 'D:\Promptbook\Agenda' -Credential (Get-Credential)
    Get-Service -Name 'ptbk-service-*'
    Start-Service -Name 'ptbk-service-<the name printed by the installer>'

Registration is automatic at boot but installation does not start the project. The first start after deliberate
stop restores the engine paused. Use the existing authorized Promptbook control path (relay/App or CLI under the
same identity) to Resume only after assessing readiness and Wallet access. SCM uses a dedicated parent process
with an isolated Windows job for its own descendants. SCM running is acknowledged only after the actual worker
answers. Do not configure SCM recovery restart actions: the Promptbook supervisor already handles crashes, and
an independent SCM restart would undo intentional availability stops.

## Normal operation and removal

- Engine pause/resume/restart continue to use existing authenticated controls; a worker crash is restored paused.
- Engine Stop/Panic ends the supervisor and SCM service, not just its child. A stopped service is started with
  Start-Service, not a second CLI daemon. Explicit Resume is required after inactive or ambiguous recovery.
- SCM Stop uses the existing **force-stop** path, so active work is interrupted and kept for recovery. For a graceful
  stop, use ptbk stop first and wait for SCM to become Stopped. OnShutdown is bounded; a Windows shutdown that cannot
  complete safely is treated conservatively (paused on next boot). No automatic execution authority is added.
- Legacy sign-in startup, foreground mode, no-persist and forgetting are not available for a registered project until
  its administrator removes the registration. Do not edit the private marker or launch metadata manually.
- Update the engine through its existing policy within its pinned installation. Changing Node, engine location,
  project directory or service identity requires deliberate uninstall/reconfiguration/reinstall; never copy secret
  environment variables or the Wallet between users.
- If registration fails mid-install, inspect the reported service and marker. The installer disables a partially
  installed service and attempts rollback. For a pending-deletion service, close any Services consoles and confirm
  deletion, then verify the exact marker/binary before cleanup. Never delete or kill unrelated services.

To uninstall, stop the engine first and verify the SCM service is Stopped, then run in elevated PowerShell:

    .\Install-Service.ps1 -ProjectPath 'D:\Promptbook\Agenda' -Action Remove

Project files, Git history, recovery records and Wallet remain untouched. The usual desktop persistent start can
be enabled again by explicitly starting under the project account.

## Acceptance checklist (use a disposable Windows Server VM first)

1. Record existing IIS site bindings, health response and service status; verify no port or binding changes after
   installation. Check the Promptbook application's configured listener separately; do not change production IIS
   or expose a new listener merely for the test.
2. Install as administrator, verify service account and Automatic startup; an attempted repeat installation must
   fail without creating another service. Inspect the quoted service binary path and its restricted ACL.
3. Start the service while the dedicated account is signed out; verify healthy SCM state, exactly one supervisor and
   one worker per project, relay connection, and Wallet unlock with no interactive prompt. Verify the former Startup
   VBS is absent and ordinary ptbk start does not create a duplicate.
4. Verify manual pause stays paused; force-stop and panic end availability. Start again and observe manual pause
   before any background task claim. Test ordinary intentional restart with one replacement; no duplicate watcher.
5. Interrupt the worker in the disposable VM; its existing supervisor must restore it paused. Interrupt the bridge;
   verify its tree exits, unrelated Node/IIS processes continue and no unapproved SCM recovery is configured.
6. Reboot without sign-in; verify service starts automatically and only work allowed by the saved operator intent
   runs. A Windows shutdown with ambiguous intent must start paused. Check relay and Wallet again.
7. Monitor both services and representative operations for 24 hours (availability, resource use, logs, restart,
   expired credentials/readiness and any interruptions). Do not use production credentials or modify production IIS
   for the first test.
8. Stop and remove the SCM registration, verify no boot startup remains and project data is intact. Verify standard
   desktop sign-in persistence still works in a separate project.

GitHub tests compile the wrapper and validate registration logic where Windows is available. These checks do not
replace a real no-login Windows Server/IIS reboot and soak test.
