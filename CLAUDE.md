# 项目约定（Claude 在本目录工作时必须遵守）

## 发版
- **不要主动发版。** 不要自行打 `v*` 标签、不要推送标签、不要创建 GitHub Release，也不要替用户决定升级版本号对外发布。只有用户明确说“发版 / 发布 / 打标签”时才做。
- 改完功能的正常收尾是：类型检查、单元测试、端到端测试通过 → 在 `CHANGELOG.md` 顶部记录改动 → 提交并推送到 `main`。本地打包到 `release/` 供用户自测可以做，但那不是发版。
- 发版流程（仅在用户要求时）：改 `package.json` 的 `version`，CHANGELOG 加 `## vX.Y.Z - 日期` 小节，`git tag vX.Y.Z && git push origin main vX.Y.Z`，CI 会构建并发布。
- 打完标签要盯到发布页真的出来。macOS 的构建机器有时排不上：任务排 15 分钟后被系统取消（注解是 `The job was not acquired by Runner of type hosted`），`release` 一步跟着被跳过，发布页不存在。不用重新打标签：`gh run rerun <运行编号> --repo Lony225/emoji-manager --failed` 只重跑失败的任务，Windows 和安卓的产物会留着。
- 发布后核对：发布页 9 个文件齐全；把 Windows 安装包下回来算 sha512，和 `latest.yml` 里的一致；安卓包的签名证书指纹是 `dcdeeab2568078ec…`（`apksigner verify --print-certs`）；`gh api repos/Lony225/emoji-manager/releases/latest` 指向新版本。再 `curl https://purge.jsdelivr.net/gh/Lony225/emoji-manager@latest/package.json` 刷新一下：检查更新连不上 GitHub 时最后会走 jsDelivr 的 `@latest`，它的缓存不刷就还停在上一个版本。
- 告诉用户“怎么升级”之前，先只读查一下他现在装的是什么（`D:\EmojiManager\Emoji Manager\Emoji Manager.exe` 的版本号，`%LOCALAPPDATA%\emoji-manager-updater\installer.exe` 是上次装的那个安装包），不要按“上一个发布的版本”去假设——他装的可能是更早的自测包。核对时下回来的正式安装包留在 `release/`，可以让他直接运行它覆盖安装，省得再下载一遍。两个版本之间应用内升级要下多少，可以拿两边的 `.exe.blockmap` 比出来（新包的块里旧包没有的才下载）。
- 升级时弹出英文框 “Failed to uninstall old application files. Please try running the installer again.: 2”：升级（手动运行安装包覆盖安装也一样）先跑旧版本的卸载程序，它把安装目录里的文件一个个搬到 `%TEMP%\nsXXXX.tmp\old-install\` 下面，有一个搬不动就全部搬回、以 2 退出，安装程序连试 5 次（约一分钟）后弹这个框。搬不动 = 搬过去之后路径超过 260 个字符（那个前缀在本机是 57 个字符），或者文件被占着。排查都是只读的：安装目录里各级目录的修改时间能看出搬到了哪一步（搬过又搬回的是出事那一刻，没轮到的还是安装时的）；把每个文件的相对路径长度加上前缀算一遍，找超过 260 的。2026-12-02 本机那次是 12-01 打的 1.5.0 自测包把安卓的构建产物带进了 `resources\app.asar.unpacked`（见下面“桌面包里不带 `node_modules`”）。带 `build/installer.nsh` 的安装程序（1.6.3 之后的）会自己兜住；用 1.6.3 及更早的安装包装之前，要先把旧安装目录里的 `resources\app.asar.unpacked` 删掉。

## 协作
- 这个目录可能同时有多个 Claude 会话在工作（例如一个改应用 `src/`，一个改网站 `site/`）。提交时只 `git add` 自己改过的文件，不要 `git add -A`；不要碰别的会话正在改的文件。
- 发现工作区文件内容比 `HEAD` 旧（像被还原成旧快照），先用 `git checkout HEAD -- <文件>` 恢复，再把自己的改动合并上去，不要把旧内容提交回去。

## 验证
- `pnpm typecheck`、`pnpm test`、`pnpm e2e:electron`（真实 Electron，占用 9333 / 9334 / 8788 / 8789 / 8790 端口）。
- **端到端测试在后台跑，不许弹到用户面前**：`scripts/e2e-lib.mjs` 的 `launchApp` 给应用带上 `EMOJI_E2E_BACKGROUND=1`，窗口摆在屏幕之外、显示时不激活、不进任务栏、也不可激活（`electron/main.ts` 的 `E2E_BACKGROUND`；不可激活是因为用户关掉或切走手上的窗口时，系统会把焦点让给下一个窗口，可能正好轮到测试窗口），每个脚本最后有一项核对“测试的窗口全程没有跑到前台”。用户自己要看着跑时才设 `E2E_SHOW=1`。新写的测试 / 演练脚本一律用 `launchApp` 启动应用，不要直接 `electron .`；主进程里新加窗口、或把窗口叫出来的地方走 `present()`，不要直接 `show()` / `focus()`。不能改成隐藏或最小化窗口：那样页面不出帧，等界面的步骤会超时。测试启动的应用也不会把自己登记成 `emojimanager://` 链接的处理程序（不带这个环境变量直接 `electron .` 会登记，网页上的链接就指到开发版上了，要等正式应用下次启动才改回来）。测试仍会用系统剪贴板（复制 / 粘贴的用例），跑的那一两分钟里剪贴板内容会被换掉。
- **测试启动的应用不联网检查更新**：正常启动是资料加载完 4 秒后去 GitHub 查一次最新版本（`src/App.tsx`）；自动测试启动的应用不查——主进程的 `E2E`（带了 `EMOJI_E2E_BACKGROUND`，或者是安装升级测试的测试版）经启动参数告诉页面（`window.emojiBridge.e2e` / `platform.e2e`）。否则构建的版本号比线上最新正式版低时（发版后在旧检出上跑、版本号还没跟上），测试中途会自动弹出「发现新版本」把正开着的对话框顶掉，完整测试断在“内置更新”那一段。设置里的「立即检查」不受影响。自动测试时主进程还把页面让它去取的地址各记一行 `[联网] 地址`（`electron/main.ts` 的 `logRequest`），`pnpm e2e:electron` 的“不自动检查更新”一段靠它核对；以后加启动后自动联网的功能，也照这样让测试启动的应用不做。测试自己打开更新对话框的那两段（“更新提示”“内置更新”）里，对话框照常去拉加速站名单、探测各加速站，日志里有这些外网地址是正常的。
- 改了默认表情包（`src/core/defaultPack.ts`、`src/core/publish.ts`、`src/core/subscription/`、`src/ui/defaultPack*.ts`、`electron/site.ts`）或网站（`site/`）：`pnpm e2e:pack` 只跑那一段（本地起一个网站，一个实例当管理员上传同步，另一个全新实例收提示并下载；`pnpm e2e:electron` 最后也会跑它），网站接口另有 `pnpm --dir site test`。测试启动的应用带 `EMOJI_DEFAULT_SOURCE=none`，不连线上的服务器。
- 改了内置更新（`electron/updater.ts`、安装包配置、CI 发布的文件）还要跑 `pnpm e2e:update`：打两个带 E2E 标识的真实安装包装到 `.e2e-tmp` 下的临时目录，走完「应用内下载 → 静默安装 → 自动重启」，跑完自动卸载。它不碰 `release/` 和本机正式安装的程序（`D:\EmojiManager`），但期间别手动打开测试版。测试版的窗口同样在后台、也不连线上的默认表情包服务器、不自动检查更新（应用按产品名 / 可执行文件名认出自己是测试版，安装程序自动拉起的那一次带不上环境变量）。
- 安装脚本的自定义部分在 `build/installer.nsh`（electron-builder 自动包含；改了它也要跑 `pnpm e2e:update`）。现在只有一件事：升级时旧版本的卸载程序没卸成，新安装程序自己把旧版本的 `resources`、`locales` 删掉接着装（先确认主程序没在运行），而不是弹 “Failed to uninstall old application files…: 2” 退出。升级测试最后有一段“旧版卸不掉时也能升级”专门造这种情况：往旧版的安装目录里放一个路径很深的文件，把安装程序的 `%TEMP%` 指到一个很深的目录。
- **桌面包里不带 `node_modules`**（`electron-builder.yml` 的 `files` 里那条 `!node_modules/**`）：页面由 vite、主进程 / 预加载 / 模板表情的工具进程由 esbuild（只把 `electron` 留在外面）各自打成了独立的文件，运行时不读任何依赖。以后加依赖照旧让它被打进去；真有打不进去的（原生库），像 `resources/meme` 那样单独放进 `extraResources`，不要去掉这条排除——本机打过安卓包之后，`node_modules/@capacitor/*/android/build` 里留着几千个路径两百多字符的 Gradle 产物，会跟着进 `resources/app.asar.unpacked`（2026-12-02 之前在本机打的自测包都带着）。`pnpm e2e:update` 会核对安装包里没有 `node_modules`、安装目录里相对路径不超过 150 个字符。
- 打包：`pnpm build` 之后 `node scripts/dist.mjs win --publish never --config.directories.output=<临时目录>`（安装版带默认表情包，约 505 MB；便携版不带；加 `--no-seed` 就都不带，打得快），再把安装包拷到 `release/`（用户常开着 `release/` 里的程序，直接在 `release/` 打包会被文件锁挡住）。直接调 `electron-builder` 打出来的不带默认表情包。
- 安卓：`pnpm dist:android --dev` 打 apk 到 `release/`（文件名带 `-dev-日期`）。脚本自动用 `D:\Android\Android Studio\jbr`（JDK 21；系统 `JAVA_HOME` 是 17，编不了）和 `D:\Android\Sdk`，缺的 SDK 组件 Gradle 自动下载。签名密钥在 `G:\emoji-manager-keys\`（`android-release.jks` + `keystore.properties`，已复制一份到 `android/keystore.properties`，均不入库，丢了就不能覆盖安装了）。
- 安卓真机 / 模拟器验证：`D:\Android\Sdk\platform-tools\adb.exe install -r <apk>`。本机有一个 Android 16 模拟器 `emoji36`（AVD 在 `D:\Android\avd`，启动要设 `ANDROID_AVD_HOME=D:/Android/avd`，`emulator -avd emoji36 -no-window -gpu swiftshader_indirect`，大约 1 分钟开机）。Git Bash 里 adb 的设备路径要加 `MSYS_NO_PATHCONV=1`，否则 `/sdcard/...` 会被改成 Windows 路径；`sdkmanager.bat` 的包名里有分号会被 cmd 拆开，用 `--package_file` 传。调试包（`--debug`）开了 WebView 调试，可以 `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>` 后用 CDP 在页面里执行 JS（`.e2e-tmp/android-test/cdp.mjs` 是现成的小工具）；正式包不打日志。
- 安卓上验证默认表情包：调试包里经 CDP 执行 `localStorage.setItem('emoji.defaultPack.source', 'http://10.0.2.2:<端口>')` 再重新加载页面，就改连本机起的测试网站（模拟器里 `10.0.2.2` 就是宿主机的 127.0.0.1；写 `none` 是关掉）。写完别马上 `am force-stop`：WebView 的 localStorage 不是写了就落盘，写完立刻强停会丢（2026-12-02 实测：马上停丢了，等 500 毫秒以上存得住），应用重启后就照常去连线上的服务器、弹出“默认表情包”的对话框——只是看界面的脚本也要先写上 `none` 并等一秒再重启。`.e2e-tmp/android-site.mjs`（起一个带两包五张图的测试网站）和 `.e2e-tmp/android-verify.mjs`（调试包走一遍认领 / 换固定编号 / 下载 / 落盘；正式签名包冒烟并核对签名）是 v1.6.0 发版前用过的脚本，不入库。`emoji36` 是调试版的系统（userdebug），系统会给每个应用的 WebView 都开调试口，正式包的进程里也看得到 `webview_devtools_remote_*`，不代表包可调试——要确认看 `adb shell run-as dev.lony.emojimanager id` 是不是被拒绝。换装签名不同的包（调试包 ↔ 正式包）要先 `adb uninstall`。
- 改了手机上的排版（`src/styles/mobile.css`，或者对话框、网格的样式）：安卓版装的是同一套页面，只靠窄屏的规则排版。`pnpm e2e:electron` 的“手机尺寸的布局”一段把页面的可视区域压成手机大小核对（三档每行个数、比屏幕高的对话框不伸出屏幕且滚得到底）。要在模拟器上看真实效果：`adb shell wm density <值>` 能把 `emoji36`（1080 像素宽）变成不同宽度的手机——480 → 页面宽 360，440 → 393，420 → 412（原值），540 → 320，360 → 480；改完 `am force-stop` 再启动应用才生效，验完 `adb shell wm density reset`。别只在原值（412 宽）上看：2026-12-01 的“小和中没区别”只在 360–379 宽出现。`.e2e-tmp/android-ui-probe.mjs` 是那次用的脚本（不入库）：逐个宽度量、截图，并用 `adb shell input swipe` 真的划一下。页面不是从屏幕顶端开始的，把页面坐标换成屏幕坐标要加上 WebView 的偏移（`uiautomator dump` 里 `android.webkit.WebView` 的 bounds）。
- `android/app/src/main/assets/public`、`capacitor.config.json`、`capacitor.plugins.json`、`res/xml/config.xml` 是 `cap sync` 生成的，不入库；改了 `src/` 要重新 `pnpm android:sync`。

## 默认表情包与它的服务器
- 应用内置的默认表情包从表情包网站（`site/`）同步，地址写在 `src/core/defaultPack.ts` 的 `DEFAULT_PACK_SOURCE`，现在是 `http://202.189.13.209:30037`：XMM 那台服务器，在服务商的 NAT 后面，公网 30037 转发到它的 8091（nginx），再到 Node（127.0.0.1:8844）。没有域名和证书，是纯 HTTP。**端口转发由用户在服务商那边配**：需要新端口时只定内网端口并告诉用户，公网端口等用户给。
- 部署：`bash site/deploy/deploy.sh`（默认 XMM；`--init` 是第一次；`DEPLOY_HOST=PP` 是原来那台带域名的）。服务名 `emoji-site`，数据在 `/var/www/emoji/data`，Node 在 `/opt/emoji-node`（单独放的一份，别动机器上其他服务的）。XMM 上还跑着别的项目的服务，不要碰。部署是把 `site/` 打包上传后覆盖解压，不会删线上多出来的文件：仓库里删掉的文件（比如 2026-12-02 换图标时的 `public/assets/icon.svg`）要另外 `ssh XMM "rm <那个文件>"`。部署前后各取一次 `/manifest.json` 比一下校验值，能确认数据没被动到；图片由 nginx 直接发，重启网站服务不影响正在下载表情的人。
- 管理员口令在 `G:\emoji-manager-keys\emoji-site-admin-password.txt`（不入库；不要把内容打印到输出里，要用就让命令直接读文件）。换口令的命令见 `site/README.md`。
- 服务器上放什么内容由用户自己决定：用应用里的「上传同步」或网站的 `/admin`。不要替用户往线上传表情；线上做验证只用临时数据，验完删掉。
- XMM 往外发只有 250–350 KB/s（2026-12-01 两次实测：5 MB 用了 15–20 秒）：全套鸭牌 380 MB 一个人下完大约要二十多分钟，几个人同时下更慢，改下载相关的逻辑时别假设网速快。
- `src/core/ids.ts` 的 `stableId`（默认表情包的分类 / 表情编号就是它算的）算法不能改：改了，已经装出去的设备上的编号就和新版本对不上，局域网同步会多出一套。`ids.test.ts` 里写死的两个期望值挂了，要改回算法而不是改期望值。

## 安装包自带的默认表情包
- Windows 安装版和 macOS 的安装包里带一份默认表情包（`resources/default-pack`：清单快照 `manifest.json` + `files/<内容的 sha256>.<格式>`），第一次打开直接装进资料库，不联网；便携版和安卓不带，照旧提示下载。应用这边的入口是 `src/ui/defaultPack.ts` 的 `importBundled`，同步引擎里是 `SyncDeps.seed` / `seedOnly`（`src/core/subscription/sync.ts`），主进程是 `seed:info` / `seed:copy`。
- 图片不进 git 仓库：打成一个 zip 挂在 GitHub 的一个**预发布**发布页上，仓库里只有 `default-pack.lock.json`（去哪下、校验值、多少张）。`pnpm dist:win` / `pnpm dist:mac`（`scripts/dist.mjs`）打包前会跑 `node scripts/default-pack-seed.mjs fetch`，把它下载、校验、解压到 `.default-pack/`（不入库），再由 afterPack 钩子（`scripts/after-pack.cjs`，看环境变量 `EMOJI_BUNDLE_SEED=1`）放进包里。
- 换一批内容（服务器上的默认表情包变了，想让新出的安装包带上新的）。这是把用户的图片公开放到 GitHub 上，**用户说了才做**：
  1. `node --experimental-strip-types scripts/default-pack-seed.mjs make --library G:/emoji-data`：清单从线上只读拉取；图片优先从本机资料库里拷，对不上的才从服务器下载。
  2. `node scripts/default-pack-seed.mjs pack`：生成 `release/default-pack-<日期>.zip`，更新 `default-pack.lock.json`。
  3. `gh release create default-pack-<日期> release/default-pack-<日期>.zip --prerelease --latest=false --title … --notes …`。**必须是预发布**：已经发出去的应用检查更新用的是 GitHub 的“最新正式版”接口，资源包的发布页要是成了正式版，所有人的检查更新都会被它带偏。
  4. 提交 lock 文件。旧的资源包发布页不要删（旧提交的 lock 还指着它，重新构建旧版本要用）。
- 资料目录和安装目录在同一个盘时，装进资料库的表情文件是安装目录里那份的硬链接（macOS 是克隆），不多占空间。应用升级时安装目录里的那份会换成新写的文件，资料库里的就成了独立的一份；所以每次启动、默认表情包检查完之后，`relinkBundled`（`src/ui/defaultPack.ts`，主进程是 `seed:relink` / `relinkBundledFile`）会把内容相同的重新指回去：两边内容都核对过才换，换法是先在旁边建好链接再改名顶替（macOS 不做）。硬链接期间两处是同一份数据，所以资料目录里的表情文件不能原地改写（现在换图、写文件都是写新文件再改名）；以后要加原地改的功能，先把 `electron/main.ts` 的 `placeBundledFile` 改成复制、并去掉重新共用。
- 实测（2026-12-01，188 张 380 MB）：带表情的安装版 505 MB，打一个约两分半钟；第一次打开 5.5 秒内（含启动）装好；两个带表情的版本之间应用内升级只下 0.8 MB（1.6.1 → 1.6.2；动了程序本体资源的版本会多：2026-12-02 换图标的 1.6.2 → 1.6.3 是 60 MB，安装包里程序本体那一段的压缩数据几乎整段变了，表情那 420 MB 一块没变）；内置更新在 `%LOCALAPPDATA%` 下留着做增量用的那份安装包也是 505 MB。
- 测试：环境变量 `EMOJI_DEFAULT_PACK_SEED=<目录>` 让应用把那个目录当成安装包自带的内容（`none` = 没带，测试启动的应用默认是它）。`pnpm e2e:pack` 的最后一段测这套逻辑；`node scripts/e2e-update-install.mjs --seed`（可以先 `--seed --build-only` 打包，再 `--seed --no-build` 跑）带着真实的资源包测安装和升级，包大，一轮十几分钟。

## 图标
- 各处的图标都是 `pnpm icons`（`scripts/make-icons.mjs`）从 `build/icon-src/` 里的一张素材生成、提交在仓库里的：`build/icon.png`（electron-builder 用它出 exe / 安装包 / icns 的图标）、`build/tray-*.png`（托盘，6 个尺寸）、安卓 `mipmap-*` 下的三套（自适应图标的前景层、老系统用的方图标和圆图标）和 `values/ic_launcher_background.xml` 的底色、`site/public/assets/icon.png`、`src/assets/app-mark.png`（应用和浮窗左上角的标志）。**不要手改这些文件，也不要让别的脚本生成它们**：`pnpm samples` 以前会顺手画一套黄色笑脸写到 `build/` 下，而 CI 打包前要跑它，那样发出去的包就是旧图标了（2026-12-02 换图标时删掉了那一段）。
- 现在用的是微软 Fluent Emoji 里“融化的脸”的立体渲染版（MIT 许可），底色奶油色 `#fff6dc`。换图标的步骤、素材的出处和许可写在 `build/icon-src/README.md`。用别人的图要先确认许可允许放进公开发布的应用；出处变了要一起改三处：`public/third-party-licenses.txt`（会打进安装包）、设置对话框最底下那一行、`README.md` 的致谢。
- 渲染借用 Electron（`scripts/make-icons-render.cjs`，离屏、不显示窗口）。先 `node scripts/make-icons.mjs --out <临时目录>` 看效果，满意了再 `pnpm icons`。
- 网站的图标和页面标志改了文件不等于线上换了：要部署（`bash site/deploy/deploy.sh`），用户说了才做。

## 环境
- 直连 GitHub 经常超时：`gh` 用 `HTTPS_PROXY=http://127.0.0.1:7897`，本仓库已配置 `git config http.proxy`。
- GitHub CLI 在 `C:\Program Files\GitHub CLI\gh.exe`（Git Bash 的 PATH 里没有）。
- 用 Write / Edit 工具写代码文件；Bash heredoc 会把 `\\` 吃成 `\`、超长命令会被拒绝。
