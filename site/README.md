# 表情包预览网站

一个小型 Node 服务：公开浏览表情包、点击复制、一键导入表情包管理器；管理员登录后上传和整理。

表情包管理器内置的**默认表情包**就是从这个网站同步的：应用里写死了它的地址（`src/core/defaultPack.ts` 的 `DEFAULT_PACK_SOURCE`），
订阅的是整站清单 `/manifest.json`——站上放了什么，所有人的默认表情包里就有什么。

- 现在的部署：XMM，`http://202.189.13.202:30037`（服务商 NAT 转发到这台机器的 8091，没有域名和证书，纯 HTTP）
- 以前的部署：PP，`https://emoji.ourmeetismyserendipity-pplovecpu.fun`

## 功能

- 首页：按表情包分组展示，搜索，点击表情复制到剪贴板（浏览器只能复制 PNG，动图复制的是第一帧），右键复制链接 / 下载原图
- 「导入到表情包管理器」：打开 `emojimanager://subscribe?url=…` 唤起桌面应用添加订阅（需要应用 1.1 以上）；也可以复制订阅地址或下载 zip 手动导入
- `/manifest.json`、`/packs/<id>/manifest.json`、`/groups/<一级>/<二级>/manifest.json`：订阅清单（整站 / 单个表情包 / 一个分组连同它下面的所有表情包），格式见仓库的 `docs/subscription-format.md`。每张图带内容哈希（`hash`）和大小（`size`），应用靠它认出本机已有的同一张图、不重复下载
- `/all.zip`、`/packs/<id>.zip`、`/groups/<一级>/<二级>.zip`：打包下载，桌面应用「导入表情包压缩包」可直接读
- `/thumbs/<包 id>/<哈希>.webp`：静态缩略图（最长边 256，动图取第一帧），首页和表情网格只加载它，点击复制 / 下载时才取原图；上传时自动生成，启动时会补齐老数据（依赖 `sharp`）
- 表情包可以放在分组里（后台编辑时填“所属分组”，如 `动物 / 猫`）；从桌面应用导出的 zip 导入后会保留原来的分类层级，首页和后台都按树展示
- `/admin`：管理员登录后新建表情包、拖拽上传（按内容去重）、改名改标签、移动删除、导入桌面应用导出的 zip、站点设置、改口令

## 两种管理方式

1. **在表情包管理器里「上传同步」**（桌面版，设置 → 默认表情包管理员）：用管理员口令登录，选本机的一个分类，应用和网站比对后只传缺的图、
   挪位置、改名、删多余的，分类的完整路径（`皮皮 / 鸭牌 / A`）就是网站上表情包的“分组 / 名称”。日常维护用这个。
2. **网页后台 `/admin`**：零散地改个名、调一下表情包的顺序或所属分组、导入 zip。

两种用的是同一个口令。网页后台登录后靠 httpOnly 的 cookie；应用登录时请求里带 `token: true`，服务器把同一个会话值放在响应里交给应用，
之后应用在 `Authorization: Bearer` 里带上它（7 天有效）。应用用到的接口：

| 接口 | 用途 |
|---|---|
| `POST /api/login` `{ password, token: true }` | 换令牌：`{ token, expiresAt }` |
| `GET /api/site` | 网站现状：每个表情包的路径、每张图的名字 / 标签 / `hash`（公开接口） |
| `POST /api/packs` `{ name, group }`、`PATCH /api/packs/:id`、`DELETE /api/packs/:id` | 建 / 改名换分组 / 删表情包 |
| `POST /api/packs/:id/stickers`（multipart） | 上传图片。文件前面可以带一个 `meta` 字段（JSON：`{ name, tags }`），给紧跟着的那个文件用 |
| `PATCH /api/stickers/:id`、`POST /api/stickers/move`、`POST /api/stickers/delete` | 改名改标签 / 换表情包 / 删除 |

已登录的管理员不受“每分钟 300 次请求”的限制（上传同步时一张图一个请求）。单张图片最多 20 MB。

## 本地运行

```bash
cd site
pnpm install
node server/set-password.mjs 你的口令     # 设置管理员口令（数据目录默认 site/data）
node server/index.mjs                     # http://127.0.0.1:8844
pnpm test                                 # 接口测试（鉴权、上传、清单）
```

环境变量：`PORT`（默认 8844）、`HOST`（默认 127.0.0.1）、`EMOJI_DATA_DIR`（数据目录）、`EMOJI_ADMIN_PASSWORD`（启动时设置口令，仅第一次需要）。

想让本机的应用连本地的网站而不是线上的：启动应用前设环境变量 `EMOJI_DEFAULT_SOURCE=http://127.0.0.1:8844`。

## 部署到服务器

`deploy/deploy.sh` 默认部署到 XMM（`~/.ssh/config` 里的主机名）。第一次：

```bash
bash site/deploy/deploy.sh --init
```

它会在 `/opt/emoji-node` 放一份 Node（XMM 上没有系统级的 Node）、建 `emoji` 用户、装依赖、装 systemd 服务（`emoji-site`，Node 监听 127.0.0.1:8844）
和 nginx 站点（`deploy/nginx-emoji-xmm.conf`，监听 8091：图片由 nginx 直接发，其余交给 Node）。
XMM 在服务商的 NAT 后面，公网端口转发（现在是 30037 → 8091）在服务商那边配。

设置 / 更换管理员口令（口令从标准输入读，不出现在命令行里；改完要重启服务）。换口令会让以前所有的登录作废：网页后台要重新登录，
各台电脑上的表情包管理器也要重新做一次管理员登录——怀疑口令或令牌泄露时就这么办：

```bash
ssh XMM "cd /var/www/emoji && runuser -u emoji -- env EMOJI_DATA_DIR=/var/www/emoji/data /opt/emoji-node/bin/node server/set-password.mjs --stdin && systemctl restart emoji-site" < 口令文件
```

之后更新代码：

```bash
bash site/deploy/deploy.sh
```

部署完想确认线上是好的（登录、上传、清单、图片、缩略图各走一遍，顺带量一下 5 MB 文件的上传下载速度；只用一个临时表情包，验完就删）：

```bash
node site/deploy/smoke.mjs http://202.189.13.202:30037 口令文件
```

公网 IP 或转发的端口变了：改 `public/client.json` 里的地址，传到 PP 站就生效，应用下次检查时自动换过去，不用发版（图片按内容哈希对得上，不会让大家重新下载）：

```bash
scp site/public/client.json PP:/var/www/emoji/public/client.json
```

另外把 `deploy.sh` 里的 `PUBLIC_URL` 和应用里的后备地址 `DEFAULT_PACK_SOURCE`（随下一版生效）也改掉。

原来那台带域名和 HTTPS 的（PP）：`DEPLOY_HOST=PP bash site/deploy/deploy.sh [--init]`，第一次还要 `ssh PP "certbot --nginx -d emoji.ourmeetismyserendipity-pplovecpu.fun"`。

数据在服务器的 `/var/www/emoji/data`（`index.json` + `images/` + `thumbs/` + `config.json`），备份这个目录即可。日志：`journalctl -u emoji-site -f`。
