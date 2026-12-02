# Windows 安装程序的自定义部分。electron-builder 会把 build/installer.nsh 自动包含到安装脚本的最前面，
# 这里定义的 customXxx 宏会在它模板里对应的位置展开（模板在 node_modules/app-builder-lib/templates/nsis/）。
#
# 两件事：
#   一、旧版本的卸载程序卸不掉时，由新安装程序自己把旧的程序文件清掉、接着装（customUnInstallCheck）。
#   二、装完把应用打开时，直接启动主程序，不经开始菜单里的快捷方式（customInstall，在文件最后）。
#
# ---------------------------------------------------------------- 一、旧版本卸不掉时自己清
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
# “主程序没在运行”怎么认：主程序文件能以可写的方式打开（正在运行、或者被别的程序占着的都打不开）。
# 打不开就隔半秒再试，最多等 10 秒——走到这一步之前，模板和旧卸载程序已经把运行着的应用强行关过好几遍，
# 这时候打不开，多半只是被别的程序占了一小会儿。等了 10 秒还打不开就放弃这一次，旧版本原样留着：
# 手动运行安装程序时提示一句；应用内升级（静默安装）什么都不弹，应用下次启动还会提示有新版本。
# 第一版的写法是“打不开一次就认定还在运行，弹框退出”，而且那个框没带 /SD。2026-12-02 一轮带着默认表情包的升级测试里
# 它就出了事：静默安装时弹出了“还在运行”的框，升级也没做成。当时应用应该没有在运行（测试没有启动它；旧卸载程序每次
# 重试前都会查一遍、查到就关，而那 5 次重试的耗时和平时没有应用在运行时一样）。是谁占着那个文件没有查到——事后拿同一个
# 文件做“刚写入 / 搬走又搬回 / 旁边刚写了几百 MB”的实验，上千次都打得开。
#
# 验证：pnpm e2e:update 的两段。“旧版卸不掉时也能升级”：往旧版的安装目录里放一个路径很深的文件，把 %TEMP% 指到一个很深的
# 目录。“主程序文件被别的程序占着时”：另起一个进程把主程序文件占住，一直占着（应当放弃、不弹框、旧版本完好），
# 和占到旧卸载程序试完之后几秒才放开（应当等到它放开、照样装上）各一遍。

LangString emojiOldVersionRunning 2052 "${PRODUCT_NAME} 还在运行，或者它的程序文件正被别的程序占着，没法换成新版本。$\r$\n$\r$\n请先把它完全退出（右下角托盘图标上点右键 → 退出），过一会儿再升级一次。"
LangString emojiOldVersionRunning 1033 "${PRODUCT_NAME} is still running, or its program files are in use by another program, so it cannot be replaced with the new version.$\r$\n$\r$\nQuit it completely first (right-click its tray icon → Quit), then update again in a moment."
LangString emojiRemoveOldVersion 2052 "旧版本没能自动卸载（它有些文件挪不动）。$\r$\n$\r$\n要直接删掉旧版本的程序文件、接着安装吗？你的表情和设置不会动。"
LangString emojiRemoveOldVersion 1033 "The previous version could not be uninstalled automatically (some of its files could not be moved).$\r$\n$\r$\nRemove the old program files directly and continue installing? Your stickers and settings are not touched."

# 在模板的 handleUninstallResult 函数里展开，这时：出错标志 = 旧卸载程序根本没启动起来；$R0 = 它的退出码（0 是卸成了）。
# ROOT_KEY：旧版本登记在注册表的哪一边（SHELL_CONTEXT 是这次安装的那一边；给所有用户安装时还会再查一遍 HKEY_CURRENT_USER）。
# 一个函数里会展开两次，所以里面不能写标签、不能声明变量：分支和循环用 LogicLib，临时值放在 $R1 / $R2 / $R3 里。
# 静默安装时这里不许弹任何东西：下面两个 MessageBox 都带 /SD（NSIS 里不带 /SD 的 MessageBox 静默安装时照样会弹出来）。
!macro emojiRecoverFromFailedUninstall ROOT_KEY
  ${if} ${Errors}
    # 卸载程序不在了之类：和模板原来的处理一样，接着装，新文件盖上去
    DetailPrint "旧版本的卸载程序启动不了，直接覆盖安装。"
  ${elseif} $R0 != 0
    DetailPrint "旧版本的卸载程序没卸成（退出码 $R0），改为直接清理旧版本的程序文件。"
    Push $R1
    Push $R2
    Push $R3
    # 旧版本装在哪：和模板里 uninstallOldVersion 读的是同一个值（手动安装时用户可能另选了目录，所以不能直接用 $INSTDIR）
    ReadRegStr $R1 ${ROOT_KEY} "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R1 == ""
      StrCpy $R1 "$INSTDIR"
    ${endif}
    # 那个目录里确实是这个应用才动手
    ${if} ${FileExists} "$R1\${APP_EXECUTABLE_FILENAME}"
      # 主程序文件得能以“可写”的方式打开才动手（只是打开再关上，不写任何东西）。打不开有两种情况，哪一种都不能硬来：
      # - 应用还在运行（正在运行的程序文件打不开）：这时去删它的文件，只会删掉一半；
      # - 被别的程序占着：占着不放的话，后面复制新文件时主程序换不掉。
      # 两种的下场都是装出一个新旧文件混在一起的应用。
      # 打不开多半只是被占了一小会儿，所以隔半秒再试，最多试 20 次（10 秒）。$R3 = 试过几次，打开了就改成 free
      StrCpy $R3 0
      ${Do}
        ClearErrors
        FileOpen $R2 "$R1\${APP_EXECUTABLE_FILENAME}" a
        ${IfNot} ${Errors}
          FileClose $R2
          StrCpy $R3 "free"
          ${ExitDo}
        ${EndIf}
        IntOp $R3 $R3 + 1
        ${If} $R3 >= 20
          ${ExitDo}
        ${EndIf}
        Sleep 500
      ${Loop}
      ${if} $R3 != "free"
        # 等了 10 秒还是打不开：放弃这一次。旧版本原样留着（旧卸载程序没卸成时已经把文件都搬回原处了）。
        # 手动运行安装程序：告诉用户怎么办。静默安装（应用内升级）：什么都不弹，应用下次启动还会提示有新版本
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(emojiOldVersionRunning)" /SD IDOK
        SetErrorLevel 2
        Quit
      ${endif}
      # 手动运行安装程序时问一句；静默安装（应用内升级）不问，直接清
      ${if} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION "$(emojiRemoveOldVersion)" /SD IDYES IDNO`
        SetErrorLevel 2
        Quit
      ${endif}
      RMDir /r "$R1\resources"
      RMDir /r "$R1\locales"
    ${endif}
    ClearErrors
    Pop $R3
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

# ---------------------------------------------------------------- 二、装完把应用打开：直接启动主程序
#
# 装完要把应用打开的有两处：应用内升级（静默安装带 --force-run，装完自动重新打开），和安装向导最后一页勾着的“运行”。
# 模板的做法是请资源管理器代为打开（StdUtils.ExecShellAsUser：安装程序哪怕提了权，应用也以普通用户的身份启动），
# 要打开的东西记在 $launchLink 里：开始菜单里有快捷方式就打开那个快捷方式，没有才是主程序。
#
# 有的电脑上，资源管理器打不开开始菜单里的快捷方式。2026-12-02 在开发机上实测：放在开始菜单目录（Start Menu 下的 Programs）
# 里的 .lnk，请资源管理器打开，8 次全都弹出 “Windows 找不到文件 '…xxx.lnk'。请确定文件名是否正确后，再试一次。”
# （新建的、指向 cmd.exe 的无害快捷方式，中文名和英文名各 4 次：动词 open、带参数、空动词、不给动词）；
# 同样的快捷方式放在别的目录里请资源管理器打开 8 次都成，开始菜单里的由别的进程打开 4 次都成，请资源管理器直接打开 exe 也成。
# 原因没有查到底：开始菜单没有被重定向，路径上没有链接，资源管理器自己也解析得到这些文件，系统里没有登记执行前的钩子。
# 后果是升级测试的测试版每次装完都没有自动打开，桌面上还留下一个这样的报错框（它属于资源管理器，不会自己消失）；
# 正式版走的是同一条路。
#
# 所以把 $launchLink 改成主程序本身。从快捷方式启动的好处（任务栏上归到同一组、通知有名字）这个应用用不上：
# 它一启动就自己设了 AppUserModelId（electron/main.ts 的 setAppUserModelId，和快捷方式上的是同一个）；开机自启一直也是直接启动主程序。
#
# customInstall 在模板的 installSection.nsh 里展开：在 $launchLink 定好之后、启动应用之前。
# 验证：pnpm e2e:update 的“装完自动把新版打开了”“资源管理器没有弹出找不到快捷方式的报错框”两项
# （安装向导最后一页的“运行”用的是同一个变量，但那一页没有自动测到）。
!macro customInstall
  StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
!macroend
