<div align="center">

<img src="build/icon.png" width="96" alt="Emoji Manager">

# 表情包管理器 Emoji Manager

本地管理表情包：多级分类、标签、收藏、搜索，点一下就复制；全局快捷键呼出桌面浮窗；输入订阅地址自动同步别人分享的表情包。

[下载最新版](https://github.com/Lony225/emoji-manager/releases/latest) · [更新日志](CHANGELOG.md) · [订阅格式](docs/subscription-format.md) · [设计文档](docs/设计文档.md)

</div>

![主窗口](docs/screenshots/main.png)

## 下载安装

到 [Releases](https://github.com/Lony225/emoji-manager/releases/latest) 页面下载：

| 系统 | 文件 | 说明 |
|---|---|---|
| Windows 10 / 11 | `Emoji.Manager-x.y.z-win-x64.exe` | 安装版：向导安装，开始菜单快捷方式，可设开机自启 |
| Windows 10 / 11 | `Emoji.Manager-x.y.z-portable.exe` | 便携版：双击直接运行，不写注册表，删掉即卸载 |
| macOS（Apple Silicon） | `Emoji.Manager-x.y.z-mac-arm64.dmg` | M1 / M2 / M3 / M4 |
| macOS（Intel） | `Emoji.Manager-x.y.z-mac-x64.dmg` | |
| Android 7.0+ | `Emoji.Manager-x.y.z-android.apk` | 手机版：点一下表情就打开系统分享面板发到微信 / QQ，长按有更多操作；相册 / 微信里「分享到」本应用即可存入。和桌面版一样由 GitHub Actions 构建，用发布密钥签名 |

Windows 安装版和 macOS 的安装包里自带一套默认表情包（现在约 380 MB，所以这几个文件有 500 MB 左右），装完打开就有；便携版和 Android 版不带，第一次启动时提示下载。

安装包目前没有代码签名：

- Windows 的 SmartScreen 提示时，点「更多信息 → 仍要运行」。
- macOS 首次打开被拦下时，到「系统设置 → 隐私与安全性」里点「仍要打开」。
- Android 需要允许「安装未知来源应用」；apk 用自己的签名密钥签名，以后的版本可以直接覆盖安装。

应用启动时会检查 GitHub 上的新版本，有更新会弹窗提示；可在设置里关闭。Windows 安装版点「下载并安装」就在应用里下载安装包（校验通过后静默安装、自动重启，表情和分类不受影响；没点安装的话退出应用时也会装上），便携版 / macOS / Android 弹窗里给的是下载链接。连不上 GitHub 时会改经公共加速站或 jsDelivr 检查，弹窗里列出各加速站线路（名单在 [docs/download-mirrors.json](docs/download-mirrors.json)），下载也可以走加速站，下载完按 GitHub 给出的校验值核对。

## 功能

| | |
|---|---|
| 导入 | 选择图片、拖拽进窗口（本地文件，或直接从浏览器拖网页上的图片；拖到某个分类上就放进去）、`Ctrl+V` 粘贴或点「粘贴」（截图、复制的图片 / 文件、网页图片，GIF 保留动画）；按内容去重，相同图片再次导入到某个分类时会把已有的移过去，不会重复 |
| 文件夹导入 | 一次选多个文件夹（或一起拖进窗口），每个文件夹成为一个分类，子文件夹逐级成为子分类；可放在任意分类下 |
| 从 QQ 里挑 | Windows 版：把 QQ 存在电脑上的图片按天列出来，默认最近 24 小时，更早的点了才加载；表情包和普通图片分开，重复的只列一张，能看大图；点选、拖动连选、整天全选，一次添加到某个分类。见下面「从 QQ 收到的图片里挑表情」 |
| 分类 | 像文件夹一样任意多级：侧栏缩进可折叠，拖动调整顺序或拖到任意分类上成为它的子分类；进入分类后顶部页签切换子分类、面包屑回到上级 |
| 标签 | 多标签、输入联想、侧栏标签云筛选（可多选）、全局重命名 / 删除 |
| 制作 | 给任意表情或图片加文字做成新表情：实时预览、拖动摆放，字体 / 字号 / 颜色 / 描边 / 阴影 / 底色可调，有一键样式；动图逐帧加字并重新编成 GIF，动画不丢。「用模板做表情」内置 [meme-generator](https://github.com/MemeCrafters/meme-generator-rs) 的 299 个沙雕模板（摸头、喜报、举牌……），选图填字即生成，直接复制或存为表情；首次使用下载一次字体（约 77 MB），模板素材按需下载 |
| 命名 | 每个表情下方一行显示「名称 / 分类」，点名称或按 `F2` 就地改名；多选后「批量改名」：统一名称加序号、加前缀后缀、查找替换（支持正则）、逐个修改，改前实时预览 |
| 使用 | 点击即复制（动图默认按文件复制以保留动画）；网格显示缩略图，动图播放可选全部 / 自动 / 悬停，几百张 GIF 也不卡；拖动框选、`Ctrl` / `Shift` 点选、筛选条上的「全选」按钮（或 `Ctrl+A`），多选后一键把多个文件一起复制、粘贴即发送 |
| 手机 | Android 版是同一套界面：点一下表情打开系统分享面板，选微信 / QQ 直接发送（可在设置里改成复制到剪贴板）；长按表情出菜单；多选后一起分享；相册、微信、浏览器里把图片「分享到」本应用即可存入，zip 表情包也能这样导入；导出 zip 走分享面板，发给文件传输助手或存到文件应用。模板表情、浮窗、文件夹导入是桌面版才有的 |
| 浮窗 | 全局快捷键（默认 `Alt+Shift+E`）呼出置顶小窗：打开即是「最近使用」，输入即搜索，`Enter` 或点击复制后自动隐藏；可「固定」常驻；把图片拖进去就添加 |
| 托盘 | 关闭主窗口最小化到托盘，快捷键照常可用；安装版可设开机自启 |
| 订阅（暂未开放） | 输入 JSON 清单地址即同步；增量更新、保留你改过的名字 / 标签 / 分类、启动时自动同步。当前版本先隐藏了入口，之后开放 |
| 分享 | 任意选中的表情、整个分类（含所有子分类）或全部，导出成 zip（含名称、标签、多级分类），对方导入即还原 |
| 局域网同步 | 电脑和手机连在同一个 Wi-Fi 里就能互相同步表情库，不用填地址、不用服务器：设置里打开后自动发现装了本应用的设备，配对一次（对方屏幕上确认配对码），之后增量同步——新加的、改名的、打标签的、移动分类的、删除的都会传到另一边，两边各自的改动都保留，相同的图片自动合并；已配对设备上线或本机有改动时自动同步 |
| 数据 | `library.json` + `stickers/` 目录，可改到同步盘目录在多台电脑间共用；自动保留上一版备份 |

<p align="center">
  <img src="docs/screenshots/float.png" width="300" alt="桌面浮窗">
  &nbsp;&nbsp;
  <img src="docs/screenshots/dark-subscriptions.png" width="560" alt="深色模式与订阅管理">
</p>

## 浮窗怎么用

1. 在任何程序里按 `Alt+Shift+E`（可在设置里改），浮窗出现在鼠标所在屏幕的右下角并聚焦搜索框。
2. 直接打字搜索名称或标签；`↑ ↓ ← →` 移动，`Enter` 复制，`Tab` 在「最近 / 收藏 / 全部 / 各分类」之间切换，`Esc` 隐藏。
3. 复制后浮窗自动隐藏，回到聊天窗口 `Ctrl+V` 粘贴即可。
4. 想让它一直留在桌面上，点标题栏的图钉「固定」：固定后复制和失焦都不会隐藏。
5. 看到想收的图，直接拖到浮窗上：浮窗会列出所有分类，松手落在哪个上面就放到哪个；不挑的话，打开着哪个分类就放进哪个，开着「最近 / 收藏 / 全部」时放进上次拖到的分类。可以一次拖好几张，网页上的图片、zip 表情包也行。
6. 改名、打标签、删除等操作在主窗口完成，浮窗会自动跟着刷新。

## 从 QQ 收到的图片里挑表情

Windows 版才有，只支持新版 QQ（9.9 及以后）。对 QQ 的文件只读，不改不删。

1. 顶栏「导入」菜单里点「从 QQ 收到的图片里挑（按日期）…」。QQ 的目录会自动找；没找到的话，在最上面填它存聊天记录的目录（一般叫 `Tencent Files`，在 QQ 设置的「存储管理」里能看到），里面哪一层都认得。登录过几个 QQ 号的，右上角可以切换。
2. 默认列出最近 24 小时的，按天分开。拉到最下面点「1 天 / 3 天 / 7 天 / 30 天」，再往前加载。
3. 先看到的是「表情包」一页：别人当表情发的，加上当图片发的里面像表情包的（会动的、小的、接近方形的、抠掉背景的，以前当表情收到过的）。看的是尺寸和格式，不认画面内容，没找到的去「普通图片」或「全部」里看看。
4. 点一下选中，按住拖过去连着选，按住 `Shift` 点选中间一段，每天的标题上能全选那一天；右下角选好放到哪个分类（或者新建一个），点「添加」。
5. 看大图：双击、点图片右上角的放大镜，或者按空格。`←` `→` 翻页，回车选中，空格或 `Esc` 返回；比窗口还大的，点一下看原始大小。
6. 画面一样的只列最清楚的一张，标着一共几张（`×3`）；表情库里早就有的不列。隐藏了几张写在上面，点「显示」都列出来。
7. 标着「小图」的是没在 QQ 里点开看过的，本机只有 QQ 压过的小图：去 QQ 里点开看一次，回来点「刷新」就能用原图。

## 表情包预览网站

仓库的 `site/` 目录是一个可以自己部署的小网站（Node）：公开浏览表情包、点击复制单张、「导入到表情包管理器」一键订阅（应用 1.1 起支持 `emojimanager://` 协议链接）、下载 zip；表情包按分类层级展示，每个分组都有自己的订阅地址（一次订阅一个一级分类连同它下面的所有子分类）；管理员登录后上传整理，也能直接导入应用导出的 zip，分类层级原样保留。部署方法见 [site/README.md](site/README.md)。

## 默认表情包

应用内置了一个表情包源（仓库 `site/` 那个网站的一份部署），走的就是下面“订阅”的那套同步：

- Windows 安装版和 macOS 的安装包里自带这套默认表情包：装完第一次打开就有，不用下载，不联网也行。资料目录和安装目录在同一个盘上时不多占空间（硬链接 / 克隆；Windows 上应用升级之后会自动重新共用）；不在一个盘就是独立的一份。
- 便携版和 Android 版不带：第一次启动会提示有一套默认表情包可以下载，写明多少张、多大，点了才开始下。
- 之后源上有新内容，启动时弹窗、平时冒泡提示，顶栏出现「表情包更新」按钮，只下有差异的部分。
- 「设置 → 默认表情包」可以关掉，或改成有更新就自动下载。
- 往源里放内容的是管理员：桌面版「设置 → 默认表情包管理员」用口令登录后，把本机的一个分类「上传同步」上去（只传服务器上没有的图，改名、挪位置、删除都会跟过去）；也可以用网站的 `/admin` 后台。
- 本机已经有的同一张图会直接认领，不会重复下载。

源的地址写在 `src/core/defaultPack.ts`；想换成自己部署的网站，启动前设环境变量 `EMOJI_DEFAULT_SOURCE=http://你的地址`（设成 `none` 则关掉这个功能）。

## 订阅：分享你的表情包（暂未开放）

> 订阅功能的代码已经就绪，当前版本先隐藏了界面入口，后续版本开放。下面的格式说明供提前准备素材参考。

把图片和一个 JSON 清单放到任何静态托管（GitHub Pages、对象存储、自己的服务器），别人在应用里输入清单地址就能订阅，你更新清单后他们重新同步即可：

```json
{
  "name": "猫猫表情包",
  "tags": ["猫"],
  "stickers": [
    "images/01.gif",
    { "id": "02", "url": "images/02.png", "name": "开心", "tags": ["开心"] }
  ]
}
```

完整格式、多包订阅、合并规则见 [docs/subscription-format.md](docs/subscription-format.md)。应用「导出」生成的 zip 解压后就是这个格式。

## 数据位置

- Windows：`%APPDATA%\emoji-manager\library`
- macOS：`~/Library/Application Support/emoji-manager/library`
- Android：应用私有目录 `files/library`（卸载应用会一并删除，备份请用「设置 → 导出全部」）
- 目录内：`library.json`（资料）、`library.json.bak`（上一版备份）、`stickers/`（图片）、`usage.json`（最近使用记录）
- 模板表情的字体、素材和预览缓存在上一级的 `meme-generator/` 目录（不随数据目录迁移，删掉会重新下载）
- 可在「设置 → 数据目录 → 更改」换到任意目录（会把现有数据复制过去）
- 局域网同步用 UDP 28617 端口发现设备、HTTP 28618 端口（被占用时随机）传输；Windows 防火墙第一次询问时请允许本应用访问专用网络。配对信息存在应用本身（不在数据目录里），换数据目录不影响

退出程序：右键托盘图标选「退出」，或在设置里关掉「关闭主窗口时最小化到托盘」后直接关窗口。

## 开发

需要 Node 22 和 pnpm。

```bash
pnpm install
pnpm samples          # 生成示例表情和示例订阅清单
pnpm icons            # 用 build/icon-src/ 里的素材重新生成各处的图标（换图标时才用，见那里的说明）
pnpm dev:electron     # 桌面版开发模式（热更新）
pnpm dev              # 浏览器版：http://localhost:5173
pnpm serve:samples    # 本地示例订阅源：http://127.0.0.1:8787/pack.json
```

检查与测试：

```bash
pnpm typecheck
pnpm test             # 单元测试
pnpm e2e:electron     # 启动真实 Electron 跑完整流程（导入、订阅、浮窗、拖拽、导出导入、重启、两个实例局域网同步、默认表情包）
pnpm e2e:float        # 把图片拖进浮窗
pnpm e2e:qq           # 从 QQ 的目录里挑图片（自己造一个假目录；只能在 Windows 上跑）
pnpm e2e:pack         # 只跑默认表情包那一段：本地起一个表情包网站，一个实例当管理员上传，另一个收提示并下载
pnpm --dir site test  # 表情包网站的接口测试
```

端到端测试在后台跑：测试启动的应用窗口摆在屏幕之外、不激活、不进任务栏，不会弹到面前，也不抢键盘焦点，跑的时候电脑可以照常用（复制 / 粘贴的用例会用到系统剪贴板）。想看着它跑，设环境变量 `E2E_SHOW=1`——这时别把窗口最小化，最小化后页面不出帧，等界面的步骤会超时。

打包：

```bash
pnpm dist:win         # release/ 下生成 Windows 安装包（带默认表情包）和便携版（不带）
pnpm dist:mac         # 需要在 macOS 上执行；dmg / zip 都带默认表情包
pnpm dist:android     # release/ 下生成 Android apk（见下）
```

安装包自带的默认表情包不在 git 仓库里：打包前会按 `default-pack.lock.json` 从 GitHub 的发布页下载一个 zip（约 380 MB），校验后放进安装包（`scripts/default-pack-seed.mjs`、`scripts/dist.mjs`）。只想快点打个不带的包自测：`pnpm build && node scripts/dist.mjs win --no-seed`。

Android 版用 [Capacitor](https://capacitorjs.com/) 把同一套页面装进原生壳，工程在 `android/`：

- 需要 Android SDK（设 `ANDROID_HOME`，或在 `android/local.properties` 里写 `sdk.dir=…`）和 JDK 21（装了 Android Studio 的话脚本会自动用它自带的 `jbr`，也可以设 `EMOJI_ANDROID_JAVA_HOME`）。缺少的 SDK 组件（API 36 平台等）Gradle 会自动下载。
- 签名：把密钥信息写在 `android/keystore.properties`（不入库）里，格式是 `storeFile=…`、`storePassword=…`、`keyAlias=…`、`keyPassword=…`；也可以用环境变量 `EMOJI_ANDROID_KEYSTORE_PROPERTIES` 指向这个文件。没有的话用调试签名，能装能用，但不能和正式签名的包互相覆盖安装。
- `pnpm dist:android --dev` 给文件名加 `-dev-日期` 后缀，`--debug` 打调试包，`pnpm android:open` 用 Android Studio 打开工程。
- 版本号和 versionCode 跟着 `package.json` 走（1.3.0 → 10300）。

## 发布新版本

1. 更新 `package.json` 的 `version`，在 `CHANGELOG.md` 顶部加一节 `## v版本号 - 日期`。
2. 提交后打同名标签并推送：

```bash
git tag v1.0.1 && git push origin main v1.0.1
```

GitHub Actions 会在 Windows 和 macOS 上构建桌面安装包、在 Ubuntu 上打安卓 apk，把它们连同 CHANGELOG 里对应的小节发布到 Releases。已安装的用户下次启动时会收到更新提示。

Windows 包旁边会一起发布 `latest.yml`（安装包的 sha512）和 `.exe.blockmap`（增量下载用）：这是 Windows 安装版「下载并安装」要读的文件，缺了的话应用会提示到发布页手动下载。本地验证整个升级流程（装旧版 → 应用内下载 → 静默安装 → 自动重启）可以跑 `pnpm e2e:update`，它用带 E2E 标识的测试包装到临时目录，不碰正式安装。

安卓 apk 用仓库 secrets 里的发布密钥签名（Settings → Secrets and variables → Actions），四个都要配：`ANDROID_KEYSTORE_BASE64`（jks 文件的 base64，Git Bash / Linux 下 `base64 -w0 android-release.jks` 的输出）、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。没配齐时，推送到 main 只是跳过安卓任务并给出警告，打 `v*` 标签则直接失败，不会发出调试签名的包；打完包 CI 还会用 apksigner 核对签名证书和密钥一致才上传。密钥丢了就不能覆盖安装升级，务必另行备份。

## 项目结构

```
electron/        主进程、preload（文件、下载、剪贴板、自定义协议、托盘、浮窗、快捷键）；memes.ts / meme-worker.ts 是模板表情引擎；lan.ts 是局域网同步的发现与 HTTP 服务；site.ts 是访问表情包网站管理接口的客户端（管理员上传同步）
android/         Android 壳（Capacitor）；app/src/main/java 里的 EmojiNativePlugin 负责剪贴板、接收分享、协议链接，LanSyncService 是局域网同步的原生部分
src/core/        与界面无关的核心：数据模型、订阅清单解析、同步算法、导出导入、store；lan/ 是局域网同步的协议与合并算法；defaultPack.ts 是内置的默认表情包，publish.ts 是管理员上传同步的比对与执行
src/platform/    平台接口 + Electron / Android（Capacitor）/ 浏览器三套实现
src/components/  界面组件
src/float/       桌面浮窗
site/            表情包预览网站（默认表情包的源）：Node 服务、网页后台、部署脚本
scripts/         构建、示例生成、端到端测试、发布说明、安卓打包
examples/        示例订阅
```

## 致谢

「用模板做表情」使用 [MemeCrafters/meme-generator-rs](https://github.com/MemeCrafters/meme-generator-rs)（MIT）的模板与渲染引擎，素材来自其仓库。

应用图标用的是微软 [Fluent Emoji](https://github.com/microsoft/fluentui-emoji)（MIT，© Microsoft Corporation）里的“融化的脸”。素材、许可证和换图标的办法在 [build/icon-src/](build/icon-src/README.md)，`pnpm icons` 用它生成各处的图标文件。

## 许可

MIT
