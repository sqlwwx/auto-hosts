# auto-hosts

NetworkManager dispatcher 一次性脚本：按「当前连接的网络 + 可达性」维护 `/etc/hosts` 里的一段托管槽位（`# >>> auto-hosts managed block >>>` … `<<<`）。源码为 `src/` 下多个 ESM 模块，npm 包 `auto-hosts` 提供 `auto-hosts` 命令；无第三方运行时依赖、无测试套件。运行时 Node.js ≥26，不要求 Bun。

## 文件职责

- `src/config.mjs` — 常量、`log()`；`src/rules.mjs` — `parseEndpoint`/`isIPv4`/`parseRules`/`ensureSection`（纯函数）；`src/system.mjs` — 外部命令、网卡/连接名、ping/端口探测；`src/hosts.mjs` — `evaluateRules`/`buildBlock`/`renderHosts`/`writeHosts`；`src/status.mjs` — `collectStatus()`（`status` 与 TUI 共用的状态行）；`src/tui.mjs` — `runTui()` 全屏状态面板；`src/main.mjs` — `cmdStatus`/`cmdInstall`/`cmdUpdate`/`installedVersion`/`run`/`main` 入口（首行 `#!/usr/bin/env node`）。
- `src/setup.mjs` — `runSetup()`：写 `/etc/NetworkManager/dispatcher.d/auto-hosts` 固定 sh wrapper（`exec <process.execPath> <main.mjs> "$@"`，root:root 0755）、删旧 `/usr/local/bin/auto-hosts` 软链、`/etc/auto-hosts.rules` 不存在时建空文件（属主 `SUDO_UID`/`SUDO_GID`）。
- `src/postinstall.mjs` — npm postinstall 入口：root 时 `runSetup()`，非 root 只提示并 exit 0；`auto-hosts install` 子命令是同一 `runSetup()` 的兜底（非 root 走 sudo 重入）。
- `package.json` — npm 包元数据：`bin: {"auto-hosts": "src/main.mjs"}`、`scripts.postinstall: "node src/postinstall.mjs"`、`engines.node >=26`、`files: ["src"]`；`.gitignore` — `node_modules/`、`auto-hosts-*.tgz`。
- `docs/` — 需求文档。改行为先走「需求文档维护流程」（见下），最终确认后再改码。

## 需求文档维护流程

改行为必须按以下顺序推进，最终确认前不动代码：

1. **需求探讨** —— 明确背景、目标、非目标。
2. **需求初步确认** —— 确认关键决策点（运行时、构建、拆分粒度、测试等）。
3. **需求文档** —— 落成 `docs/<日期>-<序号>-<标题>.md`，写状态、背景、目标、非目标。
4. **细化需求** —— 补方案细节、技术风险与验证点、验收标准；风险点先实测再写回文档。
5. **需求文档最终确认** —— 用户确认后方可改代码、脚本与约定文档。

## 校验（无 CI，靠这些）

```bash
for f in src/*.mjs; do node --check "$f"; done   # 语法检查
/usr/bin/npm pack --dry-run                     # 确认 files 白名单只打 src
```

端到端只能在真实网络或沙箱里跑：把 `HOSTS`、`RULES_FILE`、`/etc/.hosts.auto-hosts.` 临时文件前缀 `sed` 替换到 scratch 目录，伪造 `nmcli`（输出 `GENERAL.CONNECTION:<名>`）后跑各场景。必须验证：切网后其它段条目消失、`down` 只剩全局、槽位外行逐字节不变、同网络连跑两次 `/etc/hosts` 不变。TUI 用 `script -qec` 开伪终端验证：无参数/`tui` 进入、`r` 刷新、`q` 退出后终端恢复（输出含 `\x1b[?1049l`）。

## 约定

- Node.js ≥26 + ESM 源码，只用 `node:` 内建模块（fs/dns/child_process/util/net/readline）；不要求 Bun。
- 安装：`sudo npm install -g --allow-scripts=auto-hosts auto-hosts`（npm 12 默认拦安装脚本，必须带 `--allow-scripts=auto-hosts`），postinstall 自动装 dispatcher；跳过时 `sudo auto-hosts install` 兜底。更新：`sudo auto-hosts update`（`npm view/install --prefer-online` 强制 revalidate 缓存并校验安装版本；手工兜底 `sudo npm install -g --allow-scripts=auto-hosts auto-hosts@latest`）。
- 解析与副作用分离：`parseRules()` 纯函数返回 active/stale，`run()` 才读写文件。
- 段头支持逗号并列多个连接名（`[wwx_home, wwx_home-5G]`），严格相等匹配其中一个；新增段/补段都要走 `ensureSection`，别只比 `[conn]` 字面。
- 优先级以**域名**判定（docs 5.1）：`parseRules` 给规则打 `prio`（全局 0、连接段 1），`buildBlock` 按 prio 排序后用 Map 覆盖，高优先级不可达就整条域名不写、不回落全局。别改回「整行覆盖」，会误删同行其它域名。
- `apply` 非 root 时用 `spawnSync('sudo', …)` 重跑自己；`status` 保持免 sudo、只读。
- 写 `/etc/hosts` 用同目录临时文件 + `rename`（0644），只重写槽位内的行。
- 别名靠 `dns.lookup`（走 nsswitch/MagicDNS），**不要**换成 `dns.resolve4`（绕过 /etc/hosts 与 tailscale 解析器）。
- 注释与文档中文；提交信息走 conventional commits：`<type>: <做了什么>`（feat/fix/refactor/docs/chore/perf/style/test/build），一笔只做一件事。
- 运行时用户可见输出统一英文（多语言支持前）：status / console.error / syslog / TUI / postinstall 的文案不写中文；注释与文档仍中文。

## 坑

- dispatcher 以 root 运行：wrapper 用 `process.execPath` 绝对路径（`sudo npm install -g` 下是 `/usr/bin/node`，root 的 PATH 没有用户的 mise/nvm node）；用户 shell 的 npm 是 mise 的（prefix 带版本路径），安装必须用 sudo（prefix `/usr`）。
- 配置路径是常量 `/etc/auto-hosts.rules`（不再有 `__HOME__` 占位符）；直接改 `/etc/NetworkManager/dispatcher.d/auto-hosts` 无效，重装即覆盖。
- dispatcher 文件非 root 拥有 / 非 0755 / 是软链 → NetworkManager 静默忽略，无任何报错。npm 的 `/usr/bin/auto-hosts` 是软链，不能直接当 dispatcher，所以 dispatcher.d 里是固定 sh wrapper。
- 旧版留下的 `/usr/local/bin/auto-hosts` 软链在 PATH 里排在 `/usr/bin` 前，会遮住 npm 装的 `/usr/bin/auto-hosts`；`runSetup()` 会删它。
- npm 12 默认拦安装脚本：`sudo npm install -g auto-hosts` 只 warn 不跑 postinstall；需 `--allow-scripts=auto-hosts`，漏了/`--ignore-scripts` 时用 `sudo auto-hosts install` 补（非 root 的 postinstall 只提示并 exit 0）。
- npm packument 缓存：`registry.npmjs.org/auto-hosts` 带 `cache-control: public, max-age=300`，`/root/.npm` 缓存旧 metadata 会让发版后短时间 `npm install -g auto-hosts@latest` 装到旧版；`sudo auto-hosts update` 用 `--prefer-online` 强制 revalidate 并校验已安装版本，不要去掉这两个保护。
- 别名行方向易反：`A B` 是「解析 A 的地址，写给 B」（产出 `IP_A B`）。
- 取不到连接名时（nmcli 缺失/失败）不清其它段的条目；只有 `down` 才按「无网络」清，否则一断网就误删。
- 并发不处理（已列为非目标）：网卡抖动同时触发两次可能交叉写 hosts。
- 沙箱验证会真实调用 `logger`：`journalctl -t auto-hosts` 里会出现伪造 `conn=` 的条目，排障时别被误导。
- 仅 Linux + NetworkManager；仅 IPv4 规则。更新 `sudo npm install -g --allow-scripts=auto-hosts auto-hosts@latest`，wrapper 不用重装。
