# status 补充显示 hosts 槽位内容

- 状态：**已确认（2026-12-12）**，按本文实现
- 提出：2026-12-12
- 关联代码：`auto-hosts.mjs` 的 `cmdStatus()`

## 1. 背景

`auto-hosts status` 目前对槽位只输出一行：

```
managed block: 存在于第 15 行
```

排障时看不到槽位里**实际写了哪些 hosts 条目**，只能再手工 `grep -A... /etc/hosts` 去翻。
既然 status 的定位是「免 sudo、只读地看清当前状态」，槽位内容应当直接在 status 里可见。

## 2. 目标

在 `auto-hosts status` 输出中，紧接现有的 `managed block:` 行，打印托管槽位内当前的 hosts 条目。

## 3. 非目标

- 不改 `/etc/hosts`、`apply` 逻辑和规则解析行为。
- 不新增 CLI 子命令或参数，不加 sudo 要求（`/etc/hosts` 为 0644，普通用户可读）。
- 不显示槽位外的手工行、系统注释。

## 4. 输出设计

### 4.1 槽位存在且有条目

逐行原样打印标记之间的非空行，每行前加两个空格缩进，与 status 其它字段对齐：

```
managed block: 存在于第 15 行
  192.168.0.181 macmini.tailc8f6.ts.net
  172.168.16.10 wd-lab.tailc8f6.ts.net
```

条目顺序、内容与文件中的槽位一致（不做排序、不去重）。

### 4.2 边界情况

| 情况 | 输出 |
| --- | --- |
| 槽位不存在 | 保持 `managed block: 尚未创建`，不打印任何条目 |
| 槽位存在但为空（两标记紧邻或全是空行） | `managed block: 存在于第 N 行` 下一行输出 `  (空)` |

槽位起止标记取自现有 `MARK_START` / `MARK_END`，不重新发明识别规则。

## 5. 验收标准

1. 槽位有条目时，status 在 `managed block:` 行下方逐行列出槽内条目，内容与 `/etc/hosts` 槽内逐字节一致（仅多两空格缩进）。
2. 槽位不存在时输出 `尚未创建`，不报错、不打印条目。
3. 槽位为空时输出 `(空)`，不静默无输出。
4. 槽位外的手工行、注释不出现在输出中。
5. status 仍免 sudo、只读：执行前后 `/etc/hosts` 内容与 mtime 不变。
6. `node --check auto-hosts.mjs` 通过。
