#!/usr/bin/env bash
# 安装 auto-hosts：Node 单脚本装成 NetworkManager dispatcher，命令入口软链到 /usr/local/bin。
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${HOME:-/home/$(id -un)}"
LOCAL_BIN="$HOME_DIR/.local/bin"
CONF_DIR="$HOME_DIR/.local/etc/auto-hosts"
CONF="$CONF_DIR/hosts-auto.rules"
DISP_DIR=/etc/NetworkManager/dispatcher.d

# node 路径安装时解析，不硬编码：root 的 PATH 里没有用户的 mise/nvm
pick_node() {
  local c v
  for c in "${AUTO_HOSTS_NODE:-}" /usr/bin/node /usr/local/bin/node "$(command -v node || true)"; do
    [ -n "$c" ] && [ -x "$c" ] || continue
    v=$("$c" -v 2>/dev/null | sed 's/^v//; s/\..*//' || echo 0)
    if [ "${v:-0}" -ge 18 ] 2>/dev/null; then printf '%s' "$c"; return 0; fi
  done
  return 1
}
NODE=$(pick_node) || { echo "找不到 node >= 18，可用 AUTO_HOSTS_NODE=/path/to/node 指定" >&2; exit 1; }

# 真身：替换 shebang 与 __HOME__ 后以 root:root 0755 落地
# （NM 要求 dispatcher 文件 root 拥有、非软链、不可被 group/other 写）
sed -e "1s|^#!.*|#!$NODE|" -e "s|__HOME__|$HOME_DIR|g" "$REPO/auto-hosts.mjs" > "$REPO/.auto-hosts.installed"
sudo install -o root -g root -m 0755 "$REPO/.auto-hosts.installed" "$DISP_DIR/auto-hosts"
rm -f "$REPO/.auto-hosts.installed"

# 命令行入口：唯一入口 /usr/local/bin（sudo 的 secure_path 也包含），不再建 ~/.local/bin 的第二份
sudo ln -sfn "$DISP_DIR/auto-hosts" /usr/local/bin/auto-hosts
rm -f "$LOCAL_BIN/auto-hosts"

# 配置：首次安装从模板复制，之后不覆盖用户修改
mkdir -p "$CONF_DIR"
if [ ! -f "$CONF" ]; then
  cp "$REPO/hosts-auto.rules.example" "$CONF"
  echo "created $CONF"
fi

echo "node:    $NODE"
echo "installed $DISP_DIR/auto-hosts"
echo "cli:     /usr/local/bin/auto-hosts -> $DISP_DIR/auto-hosts"
echo "config:  $CONF"