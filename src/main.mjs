#!/usr/bin/env node
/**
 * auto-hosts 入口：dispatcher 调用（`<网卡> <事件>`）+ CLI（`status` / `apply` / `tui` / `install`）。
 *
 * 用法：
 * - `auto-hosts`（无参数，交互终端）或 `auto-hosts tui`：进入 TUI 状态面板
 * - `auto-hosts status`：看当前网卡 / 连接名 / 生效规则 / hosts 槽位内容（免 sudo）
 * - `sudo auto-hosts apply`：按当前网络立即应用
 * - `sudo auto-hosts install`：写 dispatcher wrapper、删旧入口、初始化配置（一次性）
 * - dispatcher 调用：`auto-hosts <网卡> <up|down|...>`
 */

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { EVENTS, HOSTS, RULES_FILE, SKIP_IFACE, log } from './config.mjs';
import { ensureSection } from './rules.mjs';
import { defaultIface, activeIface, connectionName } from './system.mjs';
import { buildBlock, renderHosts, writeHosts } from './hosts.mjs';
import { collectStatus } from './status.mjs';
import { runTui } from './tui.mjs';
import { runSetup } from './setup.mjs';

/**
 * `status` 子命令：打印网卡、连接名、各段、生效规则与 hosts 槽位内容，不做任何写入。
 * @returns {Promise<number>} 退出码
 */
export async function cmdStatus() {
  for (const line of await collectStatus()) console.log(line);
  return 0;
}

/**
 * `install` 子命令：一次性安装 dispatcher（写 wrapper、删旧入口、建配置）。
 * 非 root 时用 sudo 重新执行自己。
 * @returns {number} 退出码
 */
export function cmdInstall() {
  if (process.getuid() !== 0) {
    const r = spawnSync('sudo', [process.execPath, process.argv[1], 'install'], { stdio: 'inherit' });
    return r.status ?? 1;
  }
  runSetup();
  return 0;
}

/**
 * 主执行路径：按当前网络重算槽位并写回 hosts。
 * @param {string} iface dispatcher 传来的网卡名；空串表示全局事件、不带业务网卡
 * @param {'up'|'down'|'manual'|'dns-change'|'connectivity-change'|'dhcp4-change'} event 事件：`down` 按「无网络」只留全局规则
 * @returns {Promise<number>} 退出码：0 成功；1 无权限改 hosts
 */
export async function run(iface, event) {
  // tailscale0 等被排除的接口不算业务网卡：它的 up 只是「MagicDNS 上线」的信号，
  // 全局事件也可能不带网卡名，两种情况都按默认路由自己找业务网卡。
  let target = iface && !SKIP_IFACE.test(iface) ? iface : '';
  if (!target) {
    if (event === 'down') return 0;
    target = await activeIface();
    if (!target) return 0;
  }

  // down 说明该网络已不是当前网络，按「无网络」处理
  const conn = event === 'down' ? '' : await connectionName(target);
  if (!fs.existsSync(RULES_FILE)) return 0;

  if (conn && event !== 'down') {
    const text = fs.readFileSync(RULES_FILE, 'utf8');
    const next = ensureSection(text, conn);
    if (next !== text) {
      fs.writeFileSync(RULES_FILE, next);
      log(`added empty section [${conn}]`);
    }
  }

  const block = await buildBlock(conn);
  const original = fs.readFileSync(HOSTS, 'utf8');
  const next = renderHosts(original, block);
  if (next === original) return 0;

  if (process.getuid() !== 0) {
    console.error('Root required to edit /etc/hosts: sudo auto-hosts apply');
    return 1;
  }
  writeHosts(next);
  log(`hosts updated (iface=${target} event=${event} conn=${conn || 'none'} lines=${block.length})`);
  return 0;
}

/**
 * 入口：分发 `status` / `tui` / `apply` / `install` / dispatcher 调用形态。
 * @returns {Promise<number>} 退出码：2 表示参数不合法
 */
export async function main() {
  const args = process.argv.slice(2);
  const first = args[0] ?? '';

  // 无参数：交互终端进入 TUI；非 TTY 保持原来的用法提示
  if (args.length === 0 || first === 'tui') {
    if (process.stdin.isTTY && process.stdout.isTTY) return runTui();
    console.error('Usage: auto-hosts [tui] | auto-hosts status | sudo auto-hosts apply | sudo auto-hosts install | auto-hosts <iface> <event>');
    return 2;
  }

  if (first === 'status') return cmdStatus();
  if (first === 'install') return cmdInstall();
  if (first === 'apply') {
    // 非 root 时用 sudo 重新执行自己，省得用户记 sudo 与绝对路径
    if (process.getuid() !== 0) {
      const r = spawnSync('sudo', [process.execPath, process.argv[1], 'apply'], { stdio: 'inherit' });
      return r.status ?? 1;
    }
    return run(await defaultIface(), 'manual');
  }

  // dispatcher 形态：`<网卡|空> <事件>`；全局事件可能只把事件作为第一个参数传进来
  const [a = '', b = ''] = args;
  const event = EVENTS.has(b) ? b : EVENTS.has(a) ? a : '';
  if (!event) {
    console.error('Usage: auto-hosts [tui] | auto-hosts status | sudo auto-hosts apply | sudo auto-hosts install | auto-hosts <iface> <event>');
    return 2;
  }
  return run(EVENTS.has(b) ? a : '', event);
}

main().then(
  (code) => process.exit(code),
  (err) => {
    log(`error: ${err && err.message ? err.message : err}`);
    console.error(err);
    process.exit(1);
  },
);
