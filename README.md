# auto-hosts

NetworkManager 网络变化时，按「当前连接的网络 + 内网可达性」维护 `/etc/hosts` 里的一段托管槽位。

- 配置单文件、按 `[连接名]` 分段：段内规则只在该网络生效，无段头的行是全局规则。
- 每行 `IP[:端口] 域名`（直连）或 `域名A[:端口] 域名B`（别名：B 指向 A 的地址）。
- 带 `:端口` 时，除 ping 外还要求 TCP 端口可连接才写入；不带端口的规则降级为只 ping，与改动前一致，老配置无需改动。
- 只改 `# >>> auto-hosts managed block >>>` 与 `<<<` 之间的行，槽位外的内容一律不动。
- 经 NetworkManager dispatcher 自动执行，无需常驻进程。
- 源码拆为 `src/` 下多个模块，安装时由 `bun build` 打包成单文件 dispatcher；运行时为 Bun。

## 安装 / 更新

需要 Bun（安装时构建、运行时执行）；无需 Node。

```bash
./install.sh   # bun build 打包 + sed 替换 + 装 dispatcher（root:root）+ /usr/local/bin/auto-hosts 软链，初始化配置
./update.sh    # git pull + 重新安装；不覆盖已有配置
```

`install.sh` 安装时解析 Bun 路径（`AUTO_HOSTS_BUN` > `/usr/bin/bun` > `/usr/local/bin/bun` > `command -v bun`，可执行即可）并把 shebang 换成该绝对路径——dispatcher 以 root 运行，`env bun` 找不到用户 mise/nvm 里的 bun。dispatcher 文件必须 root 拥有、0755、非软链，否则 NetworkManager 会静默忽略。打包产物不提交进仓库，`install.sh` 每次现场构建。

## 配置

`~/.local/etc/auto-hosts/hosts-auto.rules`：

```ini
# 无段头 = 全局，任何网络生效
172.168.16.10 wd-lab.tailc8f6.ts.net

# 段名可逗号并列多个连接名，任一命中即生效
[wwx_home, wwx_home-5G]
# 带 :端口：ping 通且 TCP 22 可连接才写入（hosts 里仍只写 IP 域名）
192.168.0.181:22 macmini.tailc8f6.ts.net

# 别名：系统解析 A 的 IP，写成「IP_A B」
[wwx-android]
# 别名同样可带端口：检测 A 解析出的地址上的 5984 端口
termux.tailc8f6.ts.net:5984 macmini.tailc8f6.ts.net
```

- 段名严格等于 NetworkManager 连接名（可用 `auto-hosts status` 查）。
- 一个段可写多个连接名，用逗号分隔：`[wwx_home, wwx_home-5G]`。
- 连上没配置过的网络时会自动在配置末尾追加空的 `[连接名]` 段。
- 切网时其它段的条目自动移出槽位；`down` 时只剩全局规则。
- `:端口` 取 1–65535；端口不通的候选视为不适用，会退回次优先级的同名规则（如 termux:3730 不通时用全局 fnos 的地址）。

## 手动 / 排障

```bash
auto-hosts status            # 网卡/连接名/各段、规则状态（🎯写入/✅通/❌不通）、hosts 槽位内容（免 sudo）
auto-hosts apply             # 按当前网络立即应用（非 root 时自己 sudo 重跑）
auto-hosts                   # 无参数、交互终端：进入 TUI 状态面板（r 刷新 / a 应用 / e 编辑配置 / q 退出）
auto-hosts tui               # 同上，显式入口
journalctl -t auto-hosts --since -10m
```

## 限制

- 仅 Linux + NetworkManager；macOS（如 macmini）需另配 launchd。
- 仅支持 IPv4 规则。
- 不做并发保护：网卡频繁抖动时理论上存在并发写 `/etc/hosts` 的风险。
- 端口检测只做 TCP connect（1500ms 超时），不检测 UDP，也不做应用层探测。
- 需求与设计见 `docs/2026-12-11-01-按网络分段配置.md`、`docs/2026-12-12-01-status补充显示hosts.md`、`docs/2026-12-17-01-端口检测.md`、`docs/2026-12-25-01-无参数进入TUI模式.md`。
