# postinstall 安装 dispatcher（删除 install.sh / update.sh）

- 状态：**已确认（2026-12-25）**，按本文实现
- 提出：2026-12-25
- 关联代码：`package.json`、`src/setup.mjs`（新增）、`src/postinstall.mjs`（新增）、`src/main.mjs`、`README.md`、`AGENTS.md`、`install.sh`（删除）、`update.sh`（删除）
- 取代：`docs/2026-12-25-02-切换为标准NodeCLI.md` 中 `install.sh` / `update.sh` 相关部分

## 1. 背景

12-25-02 落地后仓库里还留着 `install.sh`、`update.sh` 两个 shell 脚本。用户提出 npm 支持安装后执行代码（`scripts.postinstall`），可以不保留脚本；同时配置路径已是常量 `/etc/auto-hosts.rules`，不需要任何找用户 home 的逻辑（旧 `~/.local/...` 一次性迁移也取消）。`auto-hosts install` 时若配置不存在要生成配置。

## 2. 目标

1. 删除 `install.sh`、`update.sh`，仓库不再有 shell 脚本。
2. `package.json` 加 `"scripts": { "postinstall": "node src/postinstall.mjs" }`；新增 `src/setup.mjs`（`runSetup()`：写 dispatcher wrapper、删旧 `/usr/local/bin/auto-hosts` 软链、缺 `/etc/auto-hosts.rules` 时建空文件）。
3. 新增 `auto-hosts install` 子命令（非 root 走 sudo 重入），调用同一 `runSetup()`；postinstall 没跑时兜底。
4. 安装：`sudo npm install -g --allow-scripts=auto-hosts auto-hosts`（npm 12 默认拦安装脚本，见 6.1）；更新：同上 `@latest`。
5. 无任何 home 查找 / 旧配置迁移逻辑：`/etc/auto-hosts.rules` 不存在 → 建空文件，属主为 sudo 调用者（`SUDO_UID`/`SUDO_GID`）。

## 3. 非目标

- 不改规则语义、`/etc/hosts` 槽位、`status`/`apply`/`tui` 行为。
- 不自动迁移旧 `~/.local/etc/auto-hosts/hosts-auto.rules`（README 提示手动 `cp`）。
- 不用 `preinstall`，不处理卸载，不引入依赖。

## 4. 需求初步确认结论

| 决策点 | 结论 |
| --- | --- |
| 安装方式 | npm `scripts.postinstall` + `auto-hosts install` 兜底子命令 |
| 脚本 | 删 `install.sh` / `update.sh` |
| 配置 | 无 home 逻辑；postinstall / `auto-hosts install` 发现 `/etc/auto-hosts.rules` 不存在就建空文件（属主 `SUDO_UID`/`SUDO_GID`） |
| 旧配置迁移 | 取消（README 提示手动 `cp`） |
| 权限 | `sudo npm install -g --allow-scripts=auto-hosts auto-hosts` 下 postinstall 以 root 跑；非 root 的 postinstall 只提示并 exit 0 |

## 5. 方案设计

### 5.1 `src/setup.mjs`

- 导出 `runSetup()`：
  - 写 `/etc/NetworkManager/dispatcher.d/auto-hosts`：`#!/bin/sh` + `exec <process.execPath> <main.mjs 绝对路径> "$@"`，chmod 0755；先删同路径旧文件（防软链）。
  - 删旧 `/usr/local/bin/auto-hosts` 软链（若是符号链接）。
  - `/etc/auto-hosts.rules` 不存在 → 建空文件 0644；`SUDO_UID`/`SUDO_GID` 存在则 `chown` 给调用者（TUI `e` 才能保存）。已有文件不覆盖，有 `SUDO_UID` 时同步 chown。
  - 无 home 查找 / 无迁移。
- main.mjs 路径：`fileURLToPath(new URL('./main.mjs', import.meta.url))`；node 路径：`process.execPath`。

### 5.2 `src/postinstall.mjs` 与 `package.json`

- `src/postinstall.mjs`：`process.getuid() !== 0` 时打印提示（请用 `sudo npm install -g --allow-scripts=auto-hosts auto-hosts` 或 `sudo auto-hosts install`）并 exit 0；否则 `runSetup()`。
- `package.json`：`"scripts": { "postinstall": "node src/postinstall.mjs" }`；`files` 仍是 `["src"]`（两个新文件都在 src 内）。
- npm 12.2.3 实测默认拦安装脚本（`npm warn install-scripts ... blocked`），要 `--allow-scripts=auto-hosts`（或 `npm config set allow-scripts=auto-hosts --location=user`）；名字匹配按 registry 解析身份（本地 tgz 的试验不匹配，发布后最终验证）。

### 5.3 `auto-hosts install` 子命令

- `main()`：在 `status`/`tui`/`apply` 之前判 `first === 'install'` → `cmdInstall()`。
- `cmdInstall()`：非 root 时 `spawnSync('sudo', [process.execPath, process.argv[1], 'install'], { stdio: 'inherit' })`（同 `apply` 模式）；root 时 `runSetup()`；返回退出码。
- 用法文案加 `sudo auto-hosts install`。作用：postinstall 被 `--ignore-scripts` / 没加 `--allow-scripts` 跳过时兜底，也可重建 dispatcher。

### 5.4 文档

- README：安装改 npm 命令（写 `--allow-scripts`），说明 postinstall 做了什么与兜底；更新命令；配置路径不变（/etc）；提旧配置手动 cp。
- AGENTS：文件职责改 setup/postinstall，删 install.sh/update.sh；校验去掉 shellcheck；坑加 npm 12 allow-scripts。
- 12-25-02 顶部标注 install.sh/update.sh 部分已被本文取代。

## 6. 风险与验证

1. **npm 12 默认拦安装脚本**：实测 `npm install -g` 打 `npm warn install-scripts ... blocked because they are not covered by allowScripts`，不加 `--allow-scripts` 不会跑 postinstall → README 写全 + `auto-hosts install` 兜底；registry 身份匹配待发布后最终验。
2. **postinstall 的 root 环境**：`sudo npm install -g` 下 uid=0，`SUDO_UID`/`SUDO_GID` 可见（实测 SUDO_UID=1000）；非 root 时 postinstall 只提示并 exit 0，不弄挂 `npm install`。
3. **绝对路径**：`process.execPath` = `/usr/bin/node`（sudo 下），`import.meta.url` 定位 main.mjs；`npm install -g --prefix <tmp>` 的 bin 软链可执行，`process.argv[1]` 形态同现状。
4. **`auto-hosts install` 非 root 重入**：复用 apply 的 `spawnSync('sudo', ...)` 模式。
5. **无 home 逻辑**：grep 确认 src 无 `homedir`/`SUDO_USER`/`~/.local`，只有 `SUDO_UID/GID` 用于 chown。
6. 沙箱验证 `runSetup()`：sed 改路径后验证 wrapper 内容/0755、旧软链删除、空配置创建与属主、已有配置不覆盖。

## 7. 验收标准

1. 仓库无 `install.sh` / `update.sh`；`node --check src/*.mjs` 通过；`npm pack --dry-run` 只含 README/package.json/`src`（含 setup/postinstall）。
2. `package.json.scripts.postinstall` 存在。
3. 安装（postinstall 或 `auto-hosts install`）：写 wrapper（root:root 0755 非软链）、删旧软链、`/etc/auto-hosts.rules` 不存在则建空文件且属主 `SUDO_UID`；已有不覆盖。
4. `auto-hosts install` 非 root 能 sudo 重入；非 root postinstall 只提示、exit 0。
5. 无 home 查找/迁移逻辑。
6. README/AGENTS 更新；12-25-02 顶部标注取代。
