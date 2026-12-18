#!/usr/bin/env bash
# 安装 auto-hosts：bun build 现场打包 + sed 替换 + 装 dispatcher，命令入口软链到 /usr/local/bin。
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${HOME:-/home/$(id -un)}"
LOCAL_BIN="$HOME_DIR/.local/bin"
CONF_DIR="$HOME_DIR/.local/etc/auto-hosts"
CONF="$CONF_DIR/hosts-auto.rules"
DISP_DIR=/etc/NetworkManager/dispatcher.d

# bun 路径安装时解析，不硬编码：root 的 PATH 里没有用户的 mise/nvm
pick_bun() {
  local c
  for c in "${AUTO_HOSTS_BUN:-}" /usr/bin/bun /usr/local/bin/bun "$(command -v bun || true)"; do
    [ -n "$c" ] && [ -x "$c" ] || continue
    printf '%s' "$c"
    return 0
  done
  return 1
}
BUN=$(pick_bun) || { echo "找不到 bun，可用 AUTO_HOSTS_BUN=/path/to/bun 指定" >&2; exit 1; }

# 现场打包成单文件，再替换 shebang 与 __HOME__ 后以 root:root 0755 落地
# （NM 要求 dispatcher 文件 root 拥有、非软链、不可被 group/other 写）
BUILT="$REPO/.auto-hosts.build.$$"
INSTALLED="$REPO/.auto-hosts.installed.$$"
trap 'rm -f "$BUILT" "$INSTALLED"' EXIT
"$BUN" build "$REPO/src/main.mjs" --target=bun --outfile="$BUILT"
sed -e "1s|^#!.*|#!$BUN|" -e "s|__HOME__|$HOME_DIR|g" "$BUILT" > "$INSTALLED"
sudo install -o root -g root -m 0755 "$INSTALLED" "$DISP_DIR/auto-hosts"

# 命令行入口：唯一入口 /usr/local/bin（sudo 的 secure_path 也包含），不再建 ~/.local/bin 的第二份
sudo ln -sfn "$DISP_DIR/auto-hosts" /usr/local/bin/auto-hosts
rm -f "$LOCAL_BIN/auto-hosts"

# 配置：首次安装从模板复制，之后不覆盖用户修改
mkdir -p "$CONF_DIR"
if [ ! -f "$CONF" ]; then
  cp "$REPO/hosts-auto.rules.example" "$CONF"
  echo "created $CONF"
fi

echo "bun:     $BUN"
echo "installed $DISP_DIR/auto-hosts"
echo "cli:     /usr/local/bin/auto-hosts -> $DISP_DIR/auto-hosts"
echo "config:  $CONF"
