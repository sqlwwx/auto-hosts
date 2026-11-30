#!/usr/bin/env bash
# 按内网可达性自动切换 /etc/hosts：规则文件用标准 hosts 格式（IP 域名...）。
# IP 通则把该行写入 /etc/hosts，不通则移除该行，交回 MagicDNS 解析。
# 由 NetworkManager dispatcher 在网络 up/down 时调用；手动：sudo /etc/NetworkManager/dispatcher.d/auto-hosts manual
set -u

HOSTS=/etc/hosts
RULES_FILE=__HOME__/.local/etc/auto-hosts/hosts-auto.rules

[ -f "$RULES_FILE" ] || exit 0
event="${2:-${1:-}}"
case "$event" in up|down|manual) ;; *) exit 0 ;; esac
case "${1:-}" in lo|tailscale0|docker0|veth*|br-*) exit 0 ;; esac

changed=0
while read -r ip names _; do
  [ -z "${ip:-}" ] && continue
  case "$ip" in \#*) continue ;; esac

  names_re=$(printf '%s' "$names" | sed 's/[.[\*^$]/\\&/g')
  if timeout 2 ping -c 1 -W 1 "$ip" >/dev/null 2>&1; then
    if ! grep -q "^${ip} ${names}$" "$HOSTS" 2>/dev/null; then
      sed -i -E "/^[^[:space:]]+[[:space:]]+${names_re}([[:space:]]|$)/d" "$HOSTS"
      printf '%s %s\n' "$ip" "$names" >> "$HOSTS"
      changed=1
    fi
  else
    if grep -qE "^[^[:space:]]+[[:space:]]+${names_re}([[:space:]]|$)" "$HOSTS" 2>/dev/null; then
      sed -i -E "/^[^[:space:]]+[[:space:]]+${names_re}([[:space:]]|$)/d" "$HOSTS"
      changed=1
    fi
  fi
done < "$RULES_FILE"

[ "$changed" -eq 1 ] && logger -t auto-hosts "hosts updated (event=$event)"
