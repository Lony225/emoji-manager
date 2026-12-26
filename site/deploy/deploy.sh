#!/usr/bin/env bash
# 把 site/ 部署到服务器（~/.ssh/config 里的主机名）。
# 默认部署到 XMM：表情包管理器内置的默认表情包就是从它那里同步的（地址写在 src/core/defaultPack.ts）。
# 用法：bash site/deploy/deploy.sh                    # 更新代码并重启
#      bash site/deploy/deploy.sh --init             # 第一次：装 Node（XMM）、建用户、装 systemd 服务和 nginx 站点
#      DEPLOY_HOST=PP bash site/deploy/deploy.sh     # 原来那台带域名和 HTTPS 的
set -euo pipefail

HOST="${DEPLOY_HOST:-XMM}"
REMOTE_DIR=/var/www/emoji
SITE_DIR="$(cd "$(dirname "$0")/.." && pwd)"

case "$HOST" in
  XMM)
    # XMM 在服务商的 NAT 后面：公网 202.189.13.202:30037 转发到这台机器的 8091（nginx），nginx 再把页面和接口交给 Node（127.0.0.1:8844）。
    # 公网 IP 或转发的端口变了：改这里的 PUBLIC_URL，还有 site/public/client.json（要传到 PP 站）和 src/core/defaultPack.ts 里的 DEFAULT_PACK_SOURCE。
    # 机器上没有系统级的 Node，单独放一份在 /opt/emoji-node，不碰别的服务自带的那些。
    NGINX_CONF=nginx-emoji-xmm.conf
    NODE_DIR=/opt/emoji-node
    NODE_VERSION=v22.14.0
    NODE_BIN=$NODE_DIR/bin/node
    PNPM="$NODE_DIR/bin/npx --yes pnpm@10"
    REGISTRY=https://registry.npmmirror.com
    LOCAL_URL=http://127.0.0.1:8091
    PUBLIC_URL=http://202.189.13.202:30037
    ;;
  PP)
    NGINX_CONF=nginx-emoji.conf
    NODE_DIR=
    NODE_VERSION=
    NODE_BIN=/usr/local/bin/node
    PNPM=pnpm
    REGISTRY=
    LOCAL_URL=http://127.0.0.1:8844
    PUBLIC_URL=https://emoji.ourmeetismyserendipity-pplovecpu.fun
    ;;
  *)
    echo "不认识的主机：$HOST（DEPLOY_HOST 只支持 XMM 或 PP）" >&2
    exit 1
    ;;
esac

echo "==> 打包上传 $SITE_DIR -> $HOST:$REMOTE_DIR"
ssh "$HOST" "mkdir -p $REMOTE_DIR"
tar -C "$SITE_DIR" -czf - --exclude=node_modules --exclude=data --exclude=data-dev --exclude=test --exclude=.DS_Store . | ssh "$HOST" "tar -xzf - -C $REMOTE_DIR"

# 远端装依赖的那几行：自带的 Node 要先放进 PATH（npx / pnpm 自己就是 Node 脚本），有镜像就用镜像
INSTALL_DEPS="
${NODE_DIR:+export PATH=$NODE_DIR/bin:\$PATH}
${REGISTRY:+export npm_config_registry=$REGISTRY}
cd $REMOTE_DIR && ($PNPM install --prod --frozen-lockfile 2>/dev/null || $PNPM install --prod)
chown -R emoji:emoji $REMOTE_DIR
"

if [[ "${1:-}" == "--init" ]]; then
  echo "==> 初始化：Node、用户、依赖、服务、nginx"
  ssh "$HOST" bash -s <<EOF
set -e
if [ -n "$NODE_DIR" ] && [ ! -x "$NODE_BIN" ]; then
  echo "安装 Node $NODE_VERSION 到 $NODE_DIR"
  cd /tmp
  curl -fsSL -o node-emoji.tar.xz https://npmmirror.com/mirrors/node/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.xz
  # 校验和从官方站点取（和下载用的镜像不是同一个来源）；官方站点连不上再退到镜像的
  sums=\$(curl -fsSL -m 30 https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt || curl -fsSL https://npmmirror.com/mirrors/node/$NODE_VERSION/SHASUMS256.txt)
  want=\$(printf '%s\n' "\$sums" | awk '\$2 == "node-$NODE_VERSION-linux-x64.tar.xz" { print \$1 }')
  got=\$(sha256sum node-emoji.tar.xz | cut -d' ' -f1)
  if [ -z "\$want" ] || [ "\$want" != "\$got" ]; then echo "Node 安装包校验失败（期望 \$want，实际 \$got）" >&2; exit 1; fi
  mkdir -p $NODE_DIR
  tar -xJf node-emoji.tar.xz -C $NODE_DIR --strip-components=1
  rm -f node-emoji.tar.xz
fi
id -u emoji >/dev/null 2>&1 || useradd --system --home $REMOTE_DIR --shell /usr/sbin/nologin emoji
mkdir -p $REMOTE_DIR/data
$INSTALL_DEPS
[ -f /etc/emoji-site.env ] || printf 'PORT=8844\nHOST=127.0.0.1\nEMOJI_DATA_DIR=$REMOTE_DIR/data\nNODE_ENV=production\n' > /etc/emoji-site.env
sed 's|^ExecStart=.*|ExecStart=$NODE_BIN server/index.mjs|' $REMOTE_DIR/deploy/emoji-site.service > /etc/systemd/system/emoji-site.service
chmod 644 /etc/systemd/system/emoji-site.service
install -m 644 $REMOTE_DIR/deploy/$NGINX_CONF /etc/nginx/sites-available/emoji
ln -sf /etc/nginx/sites-available/emoji /etc/nginx/sites-enabled/emoji
nginx -t && systemctl reload nginx
systemctl daemon-reload
systemctl enable --now emoji-site
sleep 1
systemctl --no-pager --lines=5 status emoji-site || true
EOF
else
  ssh "$HOST" bash -s <<EOF
set -e
$INSTALL_DEPS
systemctl restart emoji-site
sleep 1
systemctl --no-pager --lines=3 status emoji-site || true
EOF
fi

echo "==> 健康检查（服务器本机）"
ssh "$HOST" "curl -s -m 10 $LOCAL_URL/healthz; echo"
echo "==> 健康检查（从这台电脑走公网）"
curl -s -m 15 "$PUBLIC_URL/healthz" || echo "（公网访问没有成功：检查端口转发 / 防火墙）"
echo
echo "完成：$PUBLIC_URL"
