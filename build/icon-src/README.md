# 图标的素材

这里放的是应用图标的原始素材。仓库里各处的图标文件（`build/icon.png`、`build/tray-*.png`、安卓的 `mipmap-*`、`site/public/assets/icon.png`、`src/assets/app-mark.png`）都是 `scripts/make-icons.mjs` 用它生成的，不要手改那些文件。

## 现在用的

| 文件 | 是什么 | 来源 | 许可 |
|---|---|---|---|
| `melting-face-3d.png` | “融化的脸”（Melting face）的立体渲染版，256×256 | [microsoft/fluentui-emoji](https://github.com/microsoft/fluentui-emoji) 的 `assets/Melting face/3D/melting_face_3d.png`，原样没改 | MIT，© Microsoft Corporation（全文见 `LICENSE-fluent-emoji.txt`） |

底色是奶油色 `#fff6dc`（脚本里的 `BG`）。

素材只有 256×256 的位图：电脑和手机上的各种尺寸都够用，macOS 上把图标放到最大（访达里的大预览）会有点糊。同一套表情另有矢量版（[Iconify 的 fluent-emoji 集](https://icon-sets.iconify.design/fluent-emoji/)里的 `melting-face`），放多大都清晰，光影比立体版简单一些；要换的话把 svg 放进来、改脚本里的 `SOURCE` 就行。

## 换图标

1. 把新素材（正方形、透明底的 png 或 svg，四周留白多少无所谓）放进这个目录。**用别人的图，先确认许可允许放进公开发布的应用**，并把出处、许可证一起放进来，改上面的表。
2. 改 `scripts/make-icons.mjs` 开头的 `SOURCE`（和底色 `BG`）。先 `node scripts/make-icons.mjs --out <临时目录>` 看看效果，满意了再 `pnpm icons` 写进仓库。
3. 出处或许可变了，一起改这几处：`public/third-party-licenses.txt`（会打进安装包）、设置对话框最底下那一行（`src/components/dialogs/SettingsDialog.tsx`）、`README.md` 的“致谢”。
