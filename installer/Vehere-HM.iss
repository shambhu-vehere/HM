; Vehere-HM single-file Windows installer.
;
; Produces a single Setup.exe that deploys:
;   - Elasticsearch 8 (bundled JDK)
;   - Portable Node.js runtime
;   - Backend (Express)
;   - Compiled frontend (served by backend)
;   - NSSM to wrap backend + ES as Windows Services
;
; The installer:
;   - Installs services Vehere-HM-ES and Vehere-HM-API
;   - On first install: generates an ES password, writes it to data\.es-password
;   - Starts both services and waits until ES responds
;   - Creates a Start Menu shortcut that opens the app in the default browser
;
; Invoked by scripts/build-installer.ps1 which passes AppStageDir + OutputDir.

#define AppName "Vehere-HM"
#define AppPublisher "Vehere Technologies Pvt Ltd"
#define AppVersion "1.0.0"
#define DefaultUrl "http://localhost:7777"

#ifndef AppStageDir
  #define AppStageDir ".\\.installer-stage\\VehereHM"
#endif
#ifndef OutputDir
  #define OutputDir ".\\dist"
#endif

[Setup]
AppId={{4F9B2F54-6B4A-4BAD-A1C2-7F4F8A1B7A11}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\Vehere-HM
DefaultGroupName=Vehere-HM
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename=Vehere-HM-Setup-{#AppVersion}
; Use lzma2/normal (much faster than ultra64) - output grows ~10%,
; but compile time drops from ~30+ min to ~3-5 min on typical hardware.
Compression=lzma2/normal
SolidCompression=no
LZMAUseSeparateProcess=yes
ArchitecturesInstallIn64BitMode=x64
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
WizardStyle=modern
ShowLanguageDialog=no
UninstallDisplayIcon={app}\nodejs\node.exe
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
; Everything staged by the PowerShell build script.
Source: "{#AppStageDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Dirs]
; Ensure data dirs exist and are writable by the Services that we install.
; Note: all these are under {app} (the real install directory, e.g.
; C:\Program Files\Vehere-HM). Nothing assumes a developer-machine layout.
Name: "{app}\data";  Permissions: everyone-modify
Name: "{app}\logs";  Permissions: everyone-modify
Name: "{app}\certs"; Permissions: everyone-modify
Name: "{app}\audit-logs"; Permissions: everyone-modify
Name: "{app}\backend\data"; Permissions: everyone-modify
Name: "{app}\backend\audit-logs"; Permissions: everyone-modify
Name: "{app}\elasticsearch\data"; Permissions: everyone-modify
Name: "{app}\elasticsearch\logs"; Permissions: everyone-modify

[Icons]
Name: "{group}\Open Vehere-HM"; Filename: "{#DefaultUrl}"
Name: "{group}\Uninstall Vehere-HM"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Vehere-HM"; Filename: "{#DefaultUrl}"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"

[Run]
; 1. First-boot ES: disable security for single-node localhost. Idempotent.
Filename: "powershell.exe"; Parameters: "-ExecutionPolicy Bypass -NoProfile -File ""{app}\installer-scripts\setup-es.ps1"" -AppDir ""{app}"""; \
  StatusMsg: "Preparing Elasticsearch..."; Flags: runhidden waituntilterminated
; 2. Install both services (NSSM). Uses {app} paths.
Filename: "powershell.exe"; Parameters: "-ExecutionPolicy Bypass -NoProfile -File ""{app}\installer-scripts\install-services.ps1"" -AppDir ""{app}"""; \
  StatusMsg: "Installing Vehere-HM services..."; Flags: runhidden waituntilterminated
; 3. Start ES + wait for healthy + seed admin + start backend.
Filename: "powershell.exe"; Parameters: "-ExecutionPolicy Bypass -NoProfile -File ""{app}\installer-scripts\start-and-seed.ps1"" -AppDir ""{app}"""; \
  StatusMsg: "Starting services and seeding admin user..."; Flags: runhidden waituntilterminated
; 4. Open the app in the default browser on finish.
Filename: "{#DefaultUrl}"; Description: "Launch Vehere-HM"; Flags: shellexec postinstall nowait skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-ExecutionPolicy Bypass -NoProfile -File ""{app}\installer-scripts\uninstall-services.ps1"" -AppDir ""{app}"""; \
  RunOnceId: "RemoveServices"; Flags: runhidden waituntilterminated

[UninstallDelete]
Type: filesandordirs; Name: "{app}\data"
Type: filesandordirs; Name: "{app}\logs"
Type: filesandordirs; Name: "{app}\audit-logs"
Type: filesandordirs; Name: "{app}\backend\audit-logs"
Type: filesandordirs; Name: "{app}\elasticsearch\data"
Type: filesandordirs; Name: "{app}\elasticsearch\logs"
