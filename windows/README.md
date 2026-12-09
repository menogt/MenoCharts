# Meno Charts for Windows

Run the setup executable on Windows 10 or 11 x64. Setup installs for the current user, adds a Start menu shortcut, and offers an optional desktop shortcut. It bundles Node.js. The launcher opens a separate Microsoft Edge app window, and the notification area icon lets you reopen or quit the app.

The Windows profile is in `%LOCALAPPDATA%\Meno Charts`. It holds settings, layouts, drawings, alerts, imported data, templates, and custom indicators. Reinstalling or uninstalling the program preserves this folder. To back up the profile, quit Meno Charts and copy the folder somewhere private.

## Build the installer

Run the following from the source root. Use x64 Node.js, the Windows .NET Framework compiler, and an Inno Setup 6 or 7 compiler.

```powershell
.\windows\Build-Installer.ps1 -InnoCompiler 'C:\path\to\ISCC.exe'
```

The build writes the setup executable to `dist`. It stages the application and bundled example only. It includes the original MIT license, the bundled chart library license, and the Node.js license. Keep these notices with any redistributed build.
