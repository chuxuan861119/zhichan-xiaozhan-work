!include "${WorkNsisTemplates}\include\extractAppPackage.nsh"
!macroundef extractUsing7za

!macro extractUsing7za FILE
  Push $OUTDIR
  SetOutPath "$PLUGINSDIR\7z-out"
  Nsis7z::Extract "${FILE}"
  Pop $R0
  SetOutPath $R0

  IfFileExists "$PLUGINSDIR\7z-out\${APP_EXECUTABLE_FILENAME}" WorkStartMove
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK
    SetErrorLevel 1
    Quit

  # Move top-level entries on the same volume without overwriting existing paths.
  # Leave entries that cannot be moved, including cross-volume moves, for CopyFiles.
  WorkStartMove:
  Push $R2
  Push $R3
  ClearErrors
  FindFirst $R2 $R3 "$PLUGINSDIR\7z-out\*"
  WorkMoveNext:
    IfErrors WorkMoveDone
    StrCmp $R3 "." WorkMoveAdvance
    StrCmp $R3 ".." WorkMoveAdvance
    System::Call 'kernel32::MoveFileExW(w "$PLUGINSDIR\7z-out\$R3", w "$OUTDIR\$R3", i 0) i'
  WorkMoveAdvance:
    FindNext $R2 $R3
    Goto WorkMoveNext
  WorkMoveDone:
  FindClose $R2
  Pop $R3
  Pop $R2

  # RMDir without /r succeeds only once there are no staged files left to copy.
  ClearErrors
  RMDir "$PLUGINSDIR\7z-out"
  IfErrors 0 WorkExtractDone

  StrCpy $R1 0
  WorkRetryCopy:
    IntOp $R1 $R1 + 1
    ClearErrors
    CopyFiles /SILENT "$PLUGINSDIR\7z-out\*" $OUTDIR
    IfErrors 0 WorkExtractDone
    DetailPrint "$(appCannotBeClosed)"
    ${if} $R1 < 5
      Sleep 1000
      Goto WorkRetryCopy
    ${endif}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY WorkRetryCopy
    SetErrorLevel 1
    Quit
  WorkExtractDone:
!macroend
