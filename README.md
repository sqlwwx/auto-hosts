# auto-hosts

NetworkManager 网络变化时，按内网可达性自动切换 `/etc/hosts` 中的域名指向。

- 规则文件用**标准 hosts 格式**（`IP 域名`）。IP 可达则写入 hosts，不可达则移除该行、交回 MagicDNS 解析。
- 脚本经 NetworkManager dispatcher 自动执行，无需常驻进程。
- 配置在 `~/.local/etc/auto-hosts/hosts-auto.rules`，改配置不用动代码。

## 安装 / 更新

```bash
./install.sh   # 首次安装：装脚本 + 初始化配置
./update.sh    # git pull + 重新安装；不覆盖已有配置
```

`install.sh` 用 `sudo install -o root -g root -m 0755` 落地脚本——NetworkManager 会校验 dispatcher 文件属主和权限，软链到家目录的脚本会被静默忽略。

## 手动执行 / 验证

```bash
sudo /etc/NetworkManager/dispatcher.d/auto-hosts manual
getent hosts macmini.tailc8f6.ts.net
```

## 限制

macOS（如 macmini）没有 NetworkManager，此方案仅 Linux 端自动；macOS 需另配 launchd 定时或手动执行。
