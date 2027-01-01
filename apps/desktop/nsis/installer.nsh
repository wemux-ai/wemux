; [INPUT]: electron-builder NSIS $INSTDIR, previous 0.3.136 InstallLocation, and per-user HKCU protocol keys.
; [OUTPUT]: Wemux.exe protocol registration, 0.3.136 wemux-desktop leftover cleanup, and upgrade-safe uninstall of wemux://.
; [POS]: Custom NSIS include for the Windows assisted installer; appId/guid stay derived from com.wemux.app.
; [PROTOCOL]: Update this header when installer upgrade or protocol registration changes, then check apps/desktop/AGENTS.md.

!include LogicLib.nsh

!macro migrateLegacyWindowsInstallDir
  ; 0.3.136 registered InstallLocation under Programs\wemux-desktop. Assisted NSIS
  ; reuses that folder on upgrade, so rewrite a trailing \wemux-desktop segment
  ; to \Wemux before files are extracted. Custom folders that do not end with
  ; the legacy name stay untouched.
  StrLen $R7 "$INSTDIR"
  ${If} $R7 >= 14
    StrCpy $R8 "$INSTDIR" 14 -14
    ${If} $R8 == "\wemux-desktop"
      StrCpy $INSTDIR "$INSTDIR" -14
      StrCpy $INSTDIR "$INSTDIR\Wemux"
    ${EndIf}
  ${EndIf}
!macroend

!macro cleanupLegacyWindowsInstall
  StrCpy $R9 "$LOCALAPPDATA\Programs\wemux-desktop"
  ${If} $R9 != $INSTDIR
    ${If} ${FileExists} "$R9\wemux-desktop.exe"
      Delete "$R9\wemux-desktop.exe"
    ${EndIf}
    RMDir "$R9"
  ${EndIf}

  ${If} ${FileExists} "$DESKTOP\wemux-desktop.lnk"
    Delete "$DESKTOP\wemux-desktop.lnk"
  ${EndIf}
  ${If} ${FileExists} "$SMPROGRAMS\wemux-desktop.lnk"
    Delete "$SMPROGRAMS\wemux-desktop.lnk"
  ${EndIf}
  ${If} ${FileExists} "$SMPROGRAMS\wemux-desktop\wemux-desktop.lnk"
    Delete "$SMPROGRAMS\wemux-desktop\wemux-desktop.lnk"
  ${EndIf}
  RMDir "$SMPROGRAMS\wemux-desktop"
!macroend

!macro registerWemuxUrlProtocol
  WriteRegStr HKCU "Software\Classes\wemux" "" "URL:Wemux Protocol"
  WriteRegStr HKCU "Software\Classes\wemux" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\wemux\DefaultIcon" "" "$INSTDIR\Wemux.exe,0"
  WriteRegStr HKCU "Software\Classes\wemux\shell\open\command" "" '"$INSTDIR\Wemux.exe" "%1"'
!macroend

!macro unregisterWemuxUrlProtocol
  ReadRegStr $R6 HKCU "Software\Classes\wemux\shell\open\command" ""
  StrCpy $R5 '"$INSTDIR\Wemux.exe"'
  StrLen $R4 $R5
  StrCpy $R3 $R6 $R4
  ${If} $R3 == $R5
    DeleteRegKey HKCU "Software\Classes\wemux"
  ${EndIf}
!macroend

!macro customInit
  !insertmacro migrateLegacyWindowsInstallDir
!macroend

!macro customInstall
  !insertmacro cleanupLegacyWindowsInstall
  !insertmacro registerWemuxUrlProtocol
!macroend

!macro customUnInstall
  ; Auto-update runs the previous uninstaller with --updated; keep wemux:// so
  ; the replacement install can rewrite the command to the new Wemux.exe.
  ${ifNot} ${isUpdated}
    !insertmacro unregisterWemuxUrlProtocol
  ${endIf}
!macroend
