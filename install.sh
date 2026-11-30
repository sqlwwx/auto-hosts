#!/usr/bin/env bash
# 把脚本安装为 NetworkManager dispatcher，并初始化用户配置。
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${HOME:-/home/$(id -un)}"
CONF_DIR="$HOME_DIR/.local/etc/auto-hosts"
CONF="$CONF_DIR/hosts-auto.rules"

# 脚本：替换 __HOME__ 占位符后以 root:root 0755 落地
# （NetworkManager 要求 dispatcher 文件 root 拥有、不可被 group/other 写）
sed "s|__HOME__|$HOME_DIR|g" "$REPO/auto-hosts.sh" > "$REPO/.auto-hosts.installed"
sudo install -o root -g root -m 0755 "$REPO/.auto-hosts.installed" /etc/NetworkManager/dispatcher.d/auto-hosts
rm -f "$REPO/.auto-hosts.installed"

# 配置：首次安装从模板复制，之后不覆盖用户修改
mkdir -p "$CONF_DIR"
if [ ! -f "$CONF" ]; then
  cp "$REPO/hosts-auto.rules.example" "$CONF"
  echo "created $CONF"
fi
echo "installed /etc/NetworkManager/dispatcher.d/auto-hosts"
echo "config: $CONF"
