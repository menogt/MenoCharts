#ifndef AppVersion
  #define AppVersion "1.0.3"
#endif

[Setup]
AppId={{0B316E1E-E836-467F-A462-6260957919FE}
AppName=Meno Charts
AppVersion={#AppVersion}
AppPublisher=Meno Charts
DefaultDirName={localappdata}\Programs\Meno Charts
DefaultGroupName=Meno Charts
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputBaseFilename=MenoCharts-Setup-{#AppVersion}-x64
SetupIconFile=meno.ico
UninstallDisplayIcon={app}\Meno Charts.exe
LicenseFile=payload\app\LICENSE
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=yes

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Files]
Source: "payload\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Meno Charts"; Filename: "{app}\Meno Charts.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\Meno Charts"; Filename: "{app}\Meno Charts.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\Meno Charts.exe"; Description: "Launch Meno Charts"; Flags: nowait postinstall skipifsilent
