/**
 * `status` 状态采集：`cmdStatus` 与 TUI 共用的只读文本行。
 */

import fs from 'node:fs';
import { HOSTS, MARK_END, MARK_START, RULES_FILE } from './config.mjs';
import { parseRules } from './rules.mjs';
import { defaultIface, connectionName } from './system.mjs';
import { evaluateRules } from './hosts.mjs';

/**
 * 采集 `auto-hosts status` 要显示的全部文本行（只读，不做任何写入）。
 * 逐行与旧 `cmdStatus` 的 `console.log` 输出一致。
 * @returns {Promise<string[]>} 状态文本行
 */
export async function collectStatus() {
  const out = [];
  const iface = await defaultIface();
  const conn = await connectionName(iface);
  const exists = fs.existsSync(RULES_FILE);

  out.push(`iface:      ${iface || 'none'}`);
  out.push(`connection: ${conn || 'none'}`);
  out.push(`config:     ${RULES_FILE}${exists ? '' : ' (missing)'}`);
  if (!exists) return out;

  const text = fs.readFileSync(RULES_FILE, 'utf8');
  const sections = [...text.matchAll(/^\s*\[(.*)\]\s*$/gm)].map((m) => `[${m[1].trim()}]`);
  out.push(`sections:   ${sections.join(' ') || '(none: all rules are global)'}`);

  // 展示配置原文（含别名），标出通断与最终会写入的记录；不改任何文件
  const { active, stale } = parseRules(text, conn);
  const { details, selected } = await evaluateRules(active);
  out.push(`active:     ${active.length} (current network), stale: ${stale.length} (other networks)`);
  details.forEach((d, i) => {
    const writes = d.names.some((n) => selected.get(n)?.detailIndex === i);
    const state = writes ? '🎯' : d.ok ? '✅' : '❌';
    out.push(`  ${state} ${d.endpoint} -> ${d.names.join(' ')}`);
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
    out.push(`managed block: not created ${statusMark}`);
    return out;
  }
  out.push(`managed block: line ${s + 1} ${statusMark}`);
  const entries = lines.slice(s + 1, e).filter((l) => l.trim() !== '');
  if (entries.length === 0) out.push('  (empty)');
  else for (const l of entries) out.push(`  ${l.trimEnd()}`);
  return out;
}
