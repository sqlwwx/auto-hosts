#!/usr/bin/env bash
# 拉取最新代码并重新安装
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
cd "$REPO"
git pull --ff-only
exec "$REPO/install.sh"
