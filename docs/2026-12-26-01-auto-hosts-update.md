# 支持 auto-hosts update（绕过 npm 缓存）

- 状态：**已确认（2026-12-26）**，按本文实现
- 提出：2026-12-26
- 关联代码：`src/main.mjs`、`README.md`、`AGENTS.md`

## 1. 背景

目前更新只能手工执行 `sudo npm install -g --allow-scripts=auto-hosts auto-hosts@latest`（见 `docs/2026-12-25-03-postinstall安装dispatcher.md`）。2026-12-25 实际更新时遇到 npm 缓存导致装到旧版本的问题。

实测（2026-12-26）：

- sudo 下 npm 12.2.3，registry = `https://registry.npmjs.org/`，cache = `/root/.npm`；`/root/.npm` 里已有 `auto-hosts` 的 packument 以及 `0.1.0.tgz`、`0.1.1.tgz`。
- `curl -sI https://registry.npmjs.org/auto-hosts` 返回 `cache-control: public, max-age=300`，即 packument 在 5 分钟内可被 npm 直接复用，不向 registry 重新校验；mirror 或 registry 侧发布延迟也会放大该窗口。
- 用户 shell 的 npm 11.21.3 走 `registry.npmmirror.com`、prefix 在 mise 下；sudo 的 npm 走 `/usr`（prefix `/usr/lib`），所以更新必须 sudo 执行，否则会装到用户自己的 prefix，系统 `/usr/bin/auto-hosts` 不变。

## 2. 目标

1. 新增 `auto-hosts update` 子命令：非 root 时用 `sudo` 重新执行自己（与 `install`、`apply` 一致），在 root 下执行 npm 全局更新。
2. 更新时强制绕过 npm 的 packument 缓存（`--prefer-online`），避免发版后短时间重复安装仍拿到旧版本；npm 12 的 `allow-scripts=auto-hosts` 不能漏，postinstall 会重写 dispatcher wrapper。
3. 安装后校验实际安装版本等于目标版本；不一致则报错并以非零退出码结束，不静默假装成功。
4. 运行时用户可见输出统一英文（遵循现有约定）。

## 3. 非目标

- 不改规则语义、`/etc/hosts` 槽位、`status`/`apply`/`tui`/`install` 行为。
- 不自动清理全局 npm 缓存（`npm cache clean --force` 影响其他包），不提供版本回滚、卸载或自动定时更新。
- 不引入第三方依赖，不恢复已删除的 `update.sh`。

## 4. 需求初步确认结论

| 决策点 | 结论 |
| --- | --- |
| 命令 | `auto-hosts update`（非 root 走 `sudo` 重入） |
| 更新命令 | `npm install -g --prefer-online --allow-scripts=auto-hosts auto-hosts@latest` |
| 缓存策略 | `--prefer-online` 强制 revalidate 缓存条目；不自动 `npm cache clean` |
| 结果校验 | 比对已安装版本与 registry 最新版本，不一致报失败并提示手动清缓存 |
| 输出语言 | 英文 |

## 5. 方案设计

### 5.1 `src/main.mjs`

- 文件头用法注释补 `sudo auto-hosts update` 一行（英文）。
- `main()`：在 `status`/`tui`/`apply`/`install` 之前判 `first === 'update'` → `cmdUpdate()`。
- `cmdUpdate()`：
  - 非 root：`spawnSync('sudo', [process.execPath, process.argv[1], 'update'], { stdio: 'inherit' })`，返回其退出码（同 `cmdInstall()`）。
  - root：
    1. 用 `npm view auto-hosts version --prefer-online` 取目标版本 `latest`（失败则报错退出，不走缓存兜底）。
    2. 执行 `npm install -g --prefer-online --allow-scripts=auto-hosts auto-hosts@<latest>`，`stdio: 'inherit'`，检查退出码。
    3. 用 `npm root -g` 定位全局 node_modules，读 `<root>/auto-hosts/package.json` 的 `version`，与 `latest` 比较：
       - 相等：打印成功信息（含版本号）并返回 0。
       - 不等：打印错误（提示 `npm cache clean --force` 后重试）并返回 1。
- 纯函数/副作用边界：版本读取与比较抽成小函数便于 mock 验证；`cmdUpdate()` 仍是副作用入口。

### 5.2 文档

- `README.md`：安装/更新章节补 `sudo auto-hosts update` 及绕过 npm 缓存的说明。
- `AGENTS.md`：约定中的更新命令改为 `sudo auto-hosts update`（保留手工命令作兜底）；坑条目补 npm packument `max-age=300` 缓存与 `--prefer-online`。

## 6. 风险与验证

1. **npm 缓存 TTL**：实测 `registry.npmjs.org` 的 packument 为 `max-age=300`；`--prefer-online` 强制 cache revalidation。注意 make-fetch-happen 在 `--prefer-online` 下网络请求失败仍可能回退缓存 → 必须做第 5.1 步的版本校验兜底。
2. **registry 侧延迟**：若 registry 本身尚未同步新版本，`npm view` 与 `npm install` 都只能看到旧版本；此时版本校验会通过但装的不是新版本，属 npm 发布可见性问题，不在本命令可解范围；README 提示发布后稍等。
3. **npm 12 allow-scripts**：必须带 `--allow-scripts=auto-hosts`，否则 postinstall 不跑，dispatcher wrapper 不更新。
4. **root 的 npm 与 node**：sudo 下 `npm` 是 `/usr/bin/npm`（12.2.3），prefix `/usr/lib`；与 `process.execPath`（`/usr/bin/node`）一致，避免装到用户 mise prefix。
5. **沙箱验证**：把 `npm` 换成 scratch 里的 mock（分别模拟「缓存命中旧版」「装到目标版」「npm 失败」三种输出），验证 cmdUpdate 的退出码、调用参数与输出；`node --check src/*.mjs`、`npm pack --dry-run`。真实更新在发版后验证。

## 7. 验收标准

1. `auto-hosts update` 非 root 能 sudo 重入；root 下调用 `npm install -g --prefer-online --allow-scripts=auto-hosts auto-hosts@<latest>`，带 `--prefer-online`。
2. 目标版本来自 `npm view auto-hosts version --prefer-online`；装完校验已安装版本，不一致时输出英文错误并返回非零。
3. 所有运行时可见文案为英文；`node --check` 与 `npm pack --dry-run` 通过。
4. README / AGENTS 更新到位。
