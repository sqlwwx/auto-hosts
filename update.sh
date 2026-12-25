#!/usr/bin/env bash
# 用 npm 更新 auto-hosts 包（dispatcher wrapper 无需重装）
set -euo pipefail
exec sudo /usr/bin/npm update -g auto-hosts
