Unicode True
!include "MUI2.nsh"
!define NAME "ClefShift"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SongScriptionStudio"
!define MUI_ICON "${STAGE}\studio.ico"
!define MUI_UNICON "${STAGE}\studio.ico"
Name "${NAME}"
OutFile "${OUTPUT}\ClefShift-Setup.exe"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\SongScription Studio"
SetCompressor zlib
SetCompress off
BrandingText "${NAME} 1.15"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${NAME}.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Studio and offline transcription engine" Core
  SectionIn RO
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r /x "__pycache__" "${STAGE}\installer\${NAME}\*.*"
  ReadRegStr $0 HKCU "${KEY}" "DisplayIcon"
  StrCmp $0 "$INSTDIR\SongScription Studio.exe" 0 migrated
    Delete "$SMPROGRAMS\SongScription Studio.lnk"
    Delete "$DESKTOP\SongScription Studio.lnk"
    Delete "$INSTDIR\SongScription Studio.exe"
  migrated:
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${NAME}.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "1.15.0"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${NAME}.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd

Section "Desktop shortcut"
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${NAME}.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\${NAME}.lnk"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\${NAME}.exe"
  RMDir /r "$INSTDIR\_internal"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
