; AntroStudioSetup.exe: the one file a designer or editor downloads. Built by build-installer.ps1
; (run by the release workflow) with: ISCC /DAppVersion=... /DStageDir=... /DNodeDir=... /DDownloadsDir=... /DOutDir=...
; It needs no admin rights, no Node.js and no terminal. It copies the studio, a private Node, and
; the verified release files into the studio folder, then runs the studio's own first-time setup.
#ifndef AppVersion
  #error AppVersion is required
#endif

[Setup]
AppId={{6B0F4C1E-5A3D-4E8B-9B7A-A17E0C5D0D10}
AppName=antro studio
AppVersion={#AppVersion}
AppPublisher=EntropicEquanimity
DefaultDirName={code:DefaultHome}
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
OutputDir={#OutDir}
OutputBaseFilename=AntroStudioSetup
SetupIconFile=studio.ico
UninstallDisplayIcon={app}\studio.ico
UninstallDisplayName=antro studio
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64compatible
ArchitecturesAllowed=x64compatible
CloseApplications=yes
DirExistsWarning=no
AppendDefaultDirName=no

[Tasks]
Name: "desktopicon"; Description: "Put an antro studio icon on my desktop"; Flags: checkedonce

[Files]
Source: "{#NodeDir}\*"; DestDir: "{app}\runtime"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\*"; DestDir: "{app}\app\{#AppVersion}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#DownloadsDir}\*"; DestDir: "{app}\.studio\downloads\{#AppVersion}"; Flags: ignoreversion
Source: "studio.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "setup-home.cmd"; DestDir: "{tmp}"; Flags: deleteafterinstall

[Icons]
Name: "{autoprograms}\antro studio"; Filename: "{app}\studio-ui.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\studio.ico"; Flags: runminimized
Name: "{autodesktop}\antro studio"; Filename: "{app}\studio-ui.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\studio.ico"; Flags: runminimized; Tasks: desktopicon

[Run]
Filename: "{app}\studio-ui.cmd"; Description: "Open antro studio now"; WorkingDir: "{app}"; Flags: postinstall nowait skipifsilent shellexec runminimized

[UninstallDelete]
; The program goes; your projects, ideas and library stay.
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\.studio"
Type: files; Name: "{app}\studio.cmd"
Type: files; Name: "{app}\studio-ui.cmd"
Type: files; Name: "{app}\studio.mjs"
Type: files; Name: "{app}\setup.log"

[Code]
function DefaultHome(Param: String): String;
begin
  { An existing studio on D: (the old way to install it) keeps its data; everyone else gets a folder
    they can find, in their own user folder. }
  if DirExists('D:\antro-studio') then
    Result := 'D:\antro-studio'
  else
    Result := ExpandConstant('{%USERPROFILE}\antro-studio');
end;

{ A studio from an earlier install keeps running hidden and would go on serving the old screens: stop it first. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\studio.cmd')) then
    Exec(ExpandConstant('{cmd}'), '/S /C ""' + ExpandConstant('{app}\studio.cmd') + '" stop"', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
  Args: String;
begin
  if CurStep = ssPostInstall then
  begin
    WizardForm.StatusLabel.Caption := 'Setting up antro studio...';
    Args := '/S /C ""' + ExpandConstant('{tmp}\setup-home.cmd') + '" "' + ExpandConstant('{app}') + '" "{#AppVersion}""';
    if (not Exec(ExpandConstant('{cmd}'), Args, '', SW_HIDE, ewWaitUntilTerminated, Code)) or (Code <> 0) then
      SuppressibleMsgBox('The files were copied, but the last setup step did not finish.' + #13#10 + #13#10 +
        'Please send the file below to whoever helps you with antro studio:' + #13#10 +
        ExpandConstant('{app}\setup.log'), mbError, MB_OK, IDOK);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    SuppressibleMsgBox('antro studio is removed. Your projects, ideas and library were kept in:' + #13#10 +
      ExpandConstant('{app}') + #13#10 + 'Delete that folder yourself if you do not want them.', mbInformation, MB_OK, IDOK);
end;
