{ RedirectionGuard makes Windows refuse junctions which were created without administrator rights. It protects a Setup
  with more rights than the user whose folders it writes to. Without such rights there is nothing to gain from a junction,
  but every program started by Setup would be unable to follow the user's own ones (error 448): those of the managed
  launcher, of pnpm projects or of Node.js version managers. }
function SetProcessMitigationPolicy(Policy: Integer; var Flags: Cardinal; Size: Cardinal): BOOL;
  external 'SetProcessMitigationPolicy@kernel32.dll stdcall delayload';

{ Called before Setup or Uninstall touches any file; the programs it starts inherit the protection. }
procedure GuardElevatedProcess;
var
  Flags: Cardinal;
begin
  if not IsAdmin then
  begin
    Log('Promptbook RedirectionGuard: not needed without administrator rights.');
    Exit;
  end;
  Flags := 1; { EnforceRedirectionTrust }
  try
    { 16 = ProcessRedirectionTrustPolicy; Windows before 10 22H2 does not know it. }
    if SetProcessMitigationPolicy(16, Flags, 4) then
      Log('Promptbook RedirectionGuard: enforced for this elevated process.')
    else
      Log('Promptbook RedirectionGuard: not available (' + SysErrorMessage(DLLGetLastError) + ').');
  except
    Log('Promptbook RedirectionGuard: not available (' + GetExceptionMessage + ').');
  end;
end;
