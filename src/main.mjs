#!/usr/bin/env bun
/**
 * auto-hosts 入口：dispatcher 调用（`<网卡> <事件>`）+ CLI（`status` / `apply`）。
 *
 * 用法：
 * - `auto-hosts status`：看当前网卡 / 连接名 / 生效规则 / hosts 槽位内容（免 sudo）
 * - `sudo auto-hosts apply`：按当前网络立即应用
 * - dispatcher 调用：`auto-hosts <网卡> <up|down|...>`
 */

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { EVENTS, HOSTS, MARK_START, MARK_END, RULES_FILE, SKIP_IFACE, log } from './config.mjs';
import { parseRules, ensureSection } from './rules.mjs';
import { defaultIface, activeIface, connectionName } from './system.mjs';
import { evaluateRules, buildBlock, renderHosts, writeHosts } from './hosts.mjs';

/**
 * `status` 子命令：打印网卡、连接名、各段、生效规则与 hosts 槽位内容，不做任何写入。
 * @returns {Promise<number>} 退出码
 */
export async function cmdStatus() {
  const iface = await defaultIface();
  const conn = await connectionName(iface);
  const exists = fs.existsSync(RULES_FILE);

  console.log(`iface:      ${iface || 'none'}`);
  console.log(`connection: ${conn || 'none'}`);
  console.log(`config:     ${RULES_FILE}${exists ? '' : ' (missing)'}`);
  if (!exists) return 0;

  const text = fs.readFileSync(RULES_FILE, 'utf8');
  const sections = [...text.matchAll(/^\s*\[(.*)\]\s*$/gm)].map((m) => `[${m[1].trim()}]`);
  console.log(`sections:   ${sections.join(' ') || '(none: all rules are global)'}`);

  // 展示配置原文（含别名），标出通断与最终会写入的记录；不改任何文件
  const { active, stale } = parseRules(text, conn);
  const { details, selected } = await evaluateRules(active);
  console.log(`active:     ${active.length} (current network), stale: ${stale.length} (other networks)`);
  details.forEach((d, i) => {
    const writes = d.names.some((n) => selected.get(n)?.detailIndex === i);
    const state = writes ? '🎯' : d.ok ? '✅' : '❌';
    console.log(`  ${state} ${d.endpoint} -> ${d.names.join(' ')}`);
  });

  const lines = fs.readFileSync(HOSTS, 'utf8').split('\n');
  const s = lines.findIndex((l) => l.trim() === MARK_START);
  const e = s >= 0 ? lines.findIndex((l, i) => i > s && l.trim() === MARK_END) : -1;
  const expected = [...selected].map(([name, { ip }]) => `${ip} ${name}`);
  const same = s >= 0 && e > s
    ? (() => {
        const actual = lines.slice(s + 1, e).filter((l) => l.trim() !== '').map((l) => l.trimEnd());
        return actual.length === expected.length && actual.every((l, i) => l === expected[i]);
      })()
    : expected.length === 0;
  const statusMark = same ? '✅' : '⚠️ needs apply';
  if (s < 0 || e < 0) {
    console.log(`managed block: not created ${statusMark}`);
    return 0;
  }
  console.log(`managed block: line ${s + 1} ${statusMark}`);
  const entries = lines.slice(s + 1, e).filter((l) => l.trim() !== '');
  if (entries.length === 0) console.log('  (empty)');
  else for (const l of entries) console.log(`  ${l.trimEnd()}`);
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
 * 入口：分发 `status` / `apply` / dispatcher 三种调用形态。
 * @returns {Promise<number>} 退出码：2 表示参数不合法
 */
export async function main() {
  const args = process.argv.slice(2);
  const first = args[0] ?? '';

  if (first === 'status') return cmdStatus();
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
    console.error('Usage: auto-hosts status | sudo auto-hosts apply | auto-hosts <iface> <event>');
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
