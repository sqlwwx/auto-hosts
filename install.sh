#!/usr/bin/env bash
# 安装 auto-hosts：npm 全局装包 + 写 dispatcher wrapper + 初始化配置（Node >= 26）。
set -euo pipefail
HOME_DIR="${HOME:-/home/$(id -un)}"
CONF=/etc/auto-hosts.rules
OLD_CONF="$HOME_DIR/.local/etc/auto-hosts/hosts-auto.rules"
DISP_DIR=/etc/NetworkManager/dispatcher.d
NPM=/usr/bin/npm

# node 路径安装时解析，不硬编码：root 的 PATH 里没有用户的 mise/nvm
pick_node() {
  local c
  for c in "${AUTO_HOSTS_NODE:-}" /usr/bin/node /usr/local/bin/node "$(command -v node || true)"; do
    [ -n "$c" ] && [ -x "$c" ] || continue
    printf '%s' "$c"
    return 0
  done
  return 1
}
NODE=$(pick_node) || { echo "找不到 node，可用 AUTO_HOSTS_NODE=/path/to/node 指定" >&2; exit 1; }
if [ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -lt 26 ]; then
  echo "需要 Node >=26，当前：$("$NODE" --version)" >&2
  exit 1
fi

# 系统 npm 全局装：sudo 的 secure_path 下 node/npm 都是 /usr/bin，npm prefix 为 /usr
sudo "$NPM" install -g auto-hosts
NPM_ROOT=$(sudo "$NPM" root -g)
ENTRY="$NPM_ROOT/auto-hosts/src/main.mjs"
[ -f "$ENTRY" ] || { echo "找不到 $ENTRY，npm install 可能没成功" >&2; exit 1; }

# dispatcher 必须是 root:root 0755 的非软链文件：写固定 sh wrapper，不能用 npm 的 bin 软链
WRAPPER=$(mktemp)
trap 'rm -f "$WRAPPER"' EXIT
cat > "$WRAPPER" <<EOF
#!/bin/sh
exec "$NODE" "$ENTRY" "\$@"
EOF
sudo install -o root -g root -m 0755 "$WRAPPER" "$DISP_DIR/auto-hosts"

# 旧入口 /usr/local/bin/auto-hosts 软链在 PATH 里排在 /usr/bin 前，会遮住 npm 的 bin，删掉
sudo rm -f /usr/local/bin/auto-hosts
rm -f "$HOME_DIR/.local/bin/auto-hosts"

# 配置：旧的用户目录配置一次性迁到 /etc/auto-hosts.rules，没有就建空文件
if [ ! -f "$CONF" ]; then
  if [ -f "$OLD_CONF" ]; then
    sudo install -o "$(id -u)" -g "$(id -g)" -m 0644 "$OLD_CONF" "$CONF"
    echo "migrated $CONF"
  else
    sudo install -o "$(id -u)" -g "$(id -g)" -m 0644 /dev/null "$CONF"
    echo "created $CONF（配置示例见 README 的「配置」一节）"
  fi
fi
sudo chown "$(id -u):$(id -g)" "$CONF"

echo "node:    $NODE ($("$NODE" --version))"
echo "installed $DISP_DIR/auto-hosts"
echo "cli:     /usr/bin/auto-hosts"
echo "config:  $CONF"
