; Inno Setup script for Socrates-Setup-<version>.exe. Run through desktop/build.py, which passes
; /DAppVersion and builds desktop/dist/Socrates first.
;
; Installs for the current user by default (no admin password needed), into
; %LOCALAPPDATA%\Programs\Socrates. Each user's library stays in %LOCALAPPDATA%\Socrates and is kept
; when Socrates is uninstalled.

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif

[Setup]
AppId={{E7D19C0F-5B95-4BC8-AD3F-62E191DB037A}
AppName=Socrates
AppVersion={#AppVersion}
AppVerName=Socrates {#AppVersion}
AppPublisher=Socrates
AppPublisherURL=https://github.com/08ops/Socrates
AppSupportURL=https://github.com/08ops/Socrates/issues
AppUpdatesURL=https://github.com/08ops/Socrates/releases
AppCopyright=Copyright (c) 2026 08ops
; The licence page; silent installs (updates) skip it.
LicenseFile=..\LICENSE
DefaultDirName={autopf}\Socrates
DefaultGroupName=Socrates
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=dist
OutputBaseFilename=Socrates-Setup-{#AppVersion}
SetupIconFile=..\frontend\public\icon.ico
UninstallDisplayIcon={app}\Socrates.exe
UninstallDisplayName=Socrates
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; The logo, in the sizes Setup picks from for each display scaling (made by make_icons.py).
WizardImageFile=assets\wizard-202.png,assets\wizard-269.png,assets\wizard-336.png,assets\wizard-403.png,assets\wizard-430.png,assets\wizard-498.png,assets\wizard-534.png
WizardSmallImageFile=assets\wizard-small-58.png,assets\wizard-small-77.png,assets\wizard-small-97.png,assets\wizard-small-116.png,assets\wizard-small-124.png,assets\wizard-small-143.png,assets\wizard-small-159.png
; Setup notices a running Socrates and asks to close it (the app holds this mutex).
AppMutex=Socrates.Desktop.SingleInstance
CloseApplications=yes
VersionInfoVersion={#AppVersion}
VersionInfoProductName=Socrates

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "dist\Socrates\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; Files from an older version that this one no longer has.
Type: filesandordirs; Name: "{app}\_internal"

[Icons]
Name: "{autoprograms}\Socrates"; Filename: "{app}\Socrates.exe"
Name: "{autodesktop}\Socrates"; Filename: "{app}\Socrates.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Socrates.exe"; Description: "{cm:LaunchProgram,Socrates}"; Flags: nowait postinstall skipifsilent
