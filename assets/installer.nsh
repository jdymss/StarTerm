!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON1 "是否保留 StarTerm 的用户配置信息？$\r$\n$\r$\n选择“是(Y)”：保留电话簿、密码、配色与日志（重装后可继续使用）$\r$\n选择“否(N)”：彻底删除所有配置与本地数据" IDYES starterm_keep_data
    SetShellVarContext current
    RMDir /r "$APPDATA\starterm"
    RMDir /r "$LOCALAPPDATA\starterm-updater"
    starterm_keep_data:
  ${endif}
!macroend
