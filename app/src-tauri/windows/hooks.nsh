; freeseries registers a logon task for "Start with Windows" (src/platform/windows/autostart.rs). It has to go when
; the app goes, or Windows keeps trying to start an exe that no longer exists.
;
; Not during an update: the installer runs this uninstaller first, and deleting the task there
; would silently switch "Start with Windows" off with every new version.
;
; The audio devices go too, for the boxes ticked on the first page (installer.nsi). Removing a driver needs administrator
; rights, which this per-user uninstaller doesn't have, so remove.ps1 asks for them, once for both. A no there keeps the
; devices and removes the rest. A silent uninstall shows no page and asks nothing, so they stay.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ; People uninstall while the app runs. Closing it from here ends its watchdog too, so Windows would go on playing into
    ; a device nobody listens to. The app is ended first, then a watchdog of our own hands the output back; it waits for
    ; process 0, which is never there.
    !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    ; Only now: that question can be answered with Cancel, and then everything stays as it was.
    nsExec::Exec 'schtasks.exe /Delete /TN "freeseries" /F'
    Pop $0
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --watchdog 0 "$APPDATA\${BUNDLEID}\handback.json"'
    ; Last: until here the devices are in use.
    StrCpy $R8 ""
    ${If} $RemoveDeviceState = 1
      StrCpy $R8 "-Device"
    ${EndIf}
    ${If} $RemoveCableState = 1
      StrCpy $R8 "$R8 -Cable"
    ${EndIf}
    ${If} $R8 != ""
      DetailPrint "Removing the audio devices"
      InitPluginsDir
      ClearErrors
      ; The script answers through a file: this call gives no exit code. No file: the prompt was answered with No.
      ExecShellWait "runas" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\remove.ps1" $R8 -Result "$PLUGINSDIR\removed.txt"' SW_HIDE
      StrCpy $R9 ""
      ClearErrors
      FileOpen $R7 "$PLUGINSDIR\removed.txt" r
      ${IfNot} ${Errors}
        FileRead $R7 $R9 1
        FileClose $R7
      ${EndIf}
      ${If} $R9 == "2"
        MessageBox MB_OK|MB_ICONINFORMATION "$(removeRestart)" /SD IDOK
      ${ElseIf} $R9 != "0"
        MessageBox MB_OK|MB_ICONINFORMATION "$(removeStayed)" /SD IDOK
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; Someone runs the installer while the app plays. The template closes the app, and its watchdog with it, and may not start it
; again: "Run FreeSeries" unticked, a file that can't be written, a silent install. So the output goes back first, as above,
; with the exe that is about to be replaced. The next start takes it again.
; Not during an update from inside the app: that has let go before it starts the installer.
; Without the state file nothing ever played, and there is nothing to hand back.
!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    ${AndIf} ${FileExists} "$APPDATA\${BUNDLEID}\handback.json"
      ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --watchdog 0 "$APPDATA\${BUNDLEID}\handback.json"'
    ${EndIf}
  ${EndIf}
!macroend
