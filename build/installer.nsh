# Windows 安装程序的自定义部分。electron-builder 会把 build/installer.nsh 自动包含到安装脚本的最前面，
# 这里定义的 customXxx 宏会在它模板里对应的位置展开（模板在 node_modules/app-builder-lib/templates/nsis/）。
#
# 只有一件事：旧版本的卸载程序卸不掉时，由新安装程序自己把旧的程序文件清掉、接着装。
#
# 升级（或者在已经装了的版本上再装一次）时，安装程序先运行旧版本的卸载程序。它在这种模式下的做法是把安装目录里的文件
# 一个个搬到 %TEMP%\nsXXXX.tmp\old-install\ 下面，全部搬成功才删；有一个搬不动，就全部搬回原处、以退出码 2 结束。
# 搬不动有两种情况：
#   1. 搬过去之后路径超过 260 个字符。%TEMP% 下的那个前缀有五十多个字符（用户名越长越长），安装目录里相对路径两百来个字符的文件
#      就过不去。正式发布的包里最长不到 100；但 2026-12-01 在本机打的 1.5.0 自测包把 node_modules/@capacitor 里安卓的构建产物
#      带进了 resources\app.asar.unpacked（五千个文件，最长 207 个字符），装了它的机器 12-02 升 1.6.3 就卡在这里。
#   2. 安装目录里的某个文件正被别的程序开着（不包括资料库那头：自带的默认表情和资料库里的虽然是同一份数据（硬链接），
#      资料库里的文件被别的程序开着并不妨碍挪动安装目录里的这个名字，2026-12-02 实测过）。
# electron-builder 原来的处理：连试 5 次，然后弹一个英文框（Failed to uninstall old application files. Please try running
# the installer again.: 2）就退出。应用内升级的人看到的是：点了“立即安装”，应用没了，过一分钟冒出这么一句，新版本没装上，
# 旧版本也没再打开；重新运行安装程序还是一样。
#
# 改成：旧卸载程序没卸成，先确认主程序没在运行，再把旧版本的 resources 和 locales 两个目录删掉，然后照常往下装——
# 安装目录最上面一层的文件每个版本都同名，新文件直接盖上去；删不掉的（真被占着的）不管，安装时还会再试着盖一遍。
# 这两个目录里只有程序自己的东西，资料库和设置不在里面。
#
# 验证：pnpm e2e:update 的“旧版卸不掉时也能升级”一段（往旧版的安装目录里放一个路径很深的文件，把 %TEMP% 指到一个很深的目录）。

LangString emojiOldVersionRunning 2052 "${PRODUCT_NAME} 还在运行，没法换成新版本。$\r$\n$\r$\n请先把它完全退出（右下角托盘图标上点右键 → 退出），然后再升级一次。"
LangString emojiOldVersionRunning 1033 "${PRODUCT_NAME} is still running, so it cannot be replaced with the new version.$\r$\n$\r$\nQuit it completely first (right-click its tray icon → Quit), then update again."
LangString emojiRemoveOldVersion 2052 "旧版本没能自动卸载（它有些文件挪不动）。$\r$\n$\r$\n要直接删掉旧版本的程序文件、接着安装吗？你的表情和设置不会动。"
LangString emojiRemoveOldVersion 1033 "The previous version could not be uninstalled automatically (some of its files could not be moved).$\r$\n$\r$\nRemove the old program files directly and continue installing? Your stickers and settings are not touched."

# 在模板的 handleUninstallResult 函数里展开，这时：出错标志 = 旧卸载程序根本没启动起来；$R0 = 它的退出码（0 是卸成了）。
# ROOT_KEY：旧版本登记在注册表的哪一边（SHELL_CONTEXT 是这次安装的那一边；给所有用户安装时还会再查一遍 HKEY_CURRENT_USER）。
# 一个函数里会展开两次，所以里面不能写标签、不能声明变量：分支用 LogicLib，临时值放在 $R1 / $R2 里。
!macro emojiRecoverFromFailedUninstall ROOT_KEY
  ${if} ${Errors}
    # 卸载程序不在了之类：和模板原来的处理一样，接着装，新文件盖上去
    DetailPrint "旧版本的卸载程序启动不了，直接覆盖安装。"
  ${elseif} $R0 != 0
    DetailPrint "旧版本的卸载程序没卸成（退出码 $R0），改为直接清理旧版本的程序文件。"
    Push $R1
    Push $R2
    # 旧版本装在哪：和模板里 uninstallOldVersion 读的是同一个值（手动安装时用户可能另选了目录，所以不能直接用 $INSTDIR）
    ReadRegStr $R1 ${ROOT_KEY} "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R1 == ""
      StrCpy $R1 "$INSTDIR"
    ${endif}
    # 那个目录里确实是这个应用才动手
    ${if} ${FileExists} "$R1\${APP_EXECUTABLE_FILENAME}"
      # 主程序还在运行的话不能删：只会删掉一半，装出一个新旧文件混在一起的应用。
      # 正在运行的程序文件没法以“可写”的方式打开，拿这个来判断（只是打开再关上，不写任何东西）
      ClearErrors
      FileOpen $R2 "$R1\${APP_EXECUTABLE_FILENAME}" a
      ${if} ${Errors}
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(emojiOldVersionRunning)"
        SetErrorLevel 2
        Quit
      ${endif}
      FileClose $R2
      # 手动运行安装程序时问一句；静默安装（应用内升级）不问，直接清
      ${if} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION "$(emojiRemoveOldVersion)" /SD IDYES IDNO`
        SetErrorLevel 2
        Quit
      ${endif}
      RMDir /r "$R1\resources"
      RMDir /r "$R1\locales"
    ${endif}
    ClearErrors
    Pop $R2
    Pop $R1
  ${endif}
!macroend

!macro customUnInstallCheck
  !insertmacro emojiRecoverFromFailedUninstall SHELL_CONTEXT
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro emojiRecoverFromFailedUninstall HKEY_CURRENT_USER
!macroend
