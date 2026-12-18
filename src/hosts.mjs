/**
 * 规则评估、hosts 渲染与原子写入。
 * evaluateRules 做别名解析与探测（按域名优先级选胜出者），renderHosts 只改托管槽位。
 */

import fs from 'node:fs';
import dns from 'node:dns/promises';
import { HOSTS, RULES_FILE, MARK_START, MARK_END, log } from './config.mjs';
import { parseRules } from './rules.mjs';
import { probe } from './system.mjs';

/**
 * 评估规则：解析别名、逐条探测，并按域名优先级选出最终写入的地址。
 * buildBlock 与 status 共用，保证「写入记录」与「status 显示」完全一致。
 * @param {Array<object>} rules 当前网络生效的规则（别名尚未解析）
 * @returns {Promise<{
 *   details: Array<{rule: object, endpoint: string, names: string[], ip: string|null, ok: boolean, reason: string}>,
 *   selected: Map<string, {ip: string, detailIndex: number}>
 * }>} 每条规则的探测结果，以及域名 → 胜出规则
 */
export async function evaluateRules(rules) {
  /** @type {Array<{rule: object, endpoint: string, names: string[], ip: string|null, ok: boolean, reason: string}>} */
  const details = [];
  for (const r of rules) {
    const endpoint = (r.alias ?? r.ip) + (r.port != null ? `:${r.port}` : '');
    const names = r.alias != null ? [r.target] : r.names;
    let ip = r.ip;
    if (r.alias != null) {
      try {
        // 必须用 dns.lookup（走 nsswitch / MagicDNS），不能用 dns.resolve4 绕过 hosts 与 tailscale 解析器
        ip = (await dns.lookup(r.alias, { family: 4 })).address;
      } catch {
        log(`alias unresolved: ${r.alias} -> ${r.target}`);
        ip = null;
      }
    }
    const p = ip ? await probe(ip, r.port ?? null) : { ok: false, reason: 'unresolved' };
    details.push({ rule: r, endpoint, names, ip, ok: p.ok, reason: p.reason });
  }

  /** @type {Map<string, Array<{detailIndex: number, ip: string, port: number|null, ok: boolean, reason: string}>>} */
  const candidates = new Map();
  const order = details.map((_, i) => i).sort((a, b) => (details[a].rule.prio ?? 0) - (details[b].rule.prio ?? 0));
  for (const detailIndex of order) {
    const d = details[detailIndex];
    if (!d.ip) continue;
    for (const name of d.names) {
      if (!candidates.has(name)) candidates.set(name, []);
      // order 按 prio 升序，unshift 让高优先级/后出现者排前
      candidates.get(name).unshift({
        detailIndex,
        ip: d.ip,
        port: d.rule.port ?? null,
        ok: d.ok,
        reason: d.reason,
      });
    }
  }

  /** @type {Map<string, {ip: string, detailIndex: number}>} 域名 → 胜出候选 */
  const selected = new Map();
  for (const [name, list] of candidates) {
    for (const c of list) {
      if (!c.ok) {
        if (c.reason.startsWith('port ')) log(`port closed: ${c.ip}:${c.port} (${name})`);
        continue;
      }
      selected.set(name, { ip: c.ip, detailIndex: c.detailIndex });
      break;
    }
  }
  return { details, selected };
}

/**
 * 计算当前网络应写入槽位的行。
 * @param {string} conn 当前连接名
 * @returns {Promise<string[]>} 形如 `IP 域名` 的行，一行一个域名
 */
export async function buildBlock(conn) {
  const text = fs.readFileSync(RULES_FILE, 'utf8');
  const { active } = parseRules(text, conn);
  const { selected } = await evaluateRules(active);
  return [...selected].map(([name, { ip }]) => `${ip} ${name}`);
}

/**
 * 把一行拆成 `[地址, 域名...]`；空行、注释、少于两个字段返回 null。
 * @param {string} line hosts 文件里的一行
 * @returns {string[]|null} 字段数组
 */
export const tokensOf = (line) => {
  const t = line.replace(/#.*$/, '').trim().split(/\s+/).filter(Boolean);
  return t.length >= 2 ? t : null;
};

/**
 * 生成新的 hosts 内容：只替换托管槽位内的行，槽位外原样保留。
 * 槽位不存在（或标记不成对）时把槽位追加到文件末尾。
 * @param {string} text 现有 hosts 全文
 * @param {string[]} blockLines 槽位内应有的条目
 * @returns {string} 新的 hosts 全文
 */
export function renderHosts(text, blockLines) {
  const lines = text.split('\n');
  const s = lines.findIndex((l) => l.trim() === MARK_START);
  const e = s >= 0 ? lines.findIndex((l, i) => i > s && l.trim() === MARK_END) : -1;
  const block = [MARK_START, ...blockLines, MARK_END];

  if (s >= 0 && e > s) {
    return [...lines.slice(0, s), ...block, ...lines.slice(e + 1)].join('\n');
  }

  const trimmed = [...lines];
  while (trimmed.length && trimmed[trimmed.length - 1].trim() === '') trimmed.pop();
  return [...trimmed, '', ...block, ''].join('\n');
}

/**
 * 原子写入 hosts：同目录临时文件 + rename，避免写到一半留下残缺文件。
 * @param {string} text 新的 hosts 全文
 * @returns {void}
 * @throws {Error} 无权限或写入失败时抛出
 */
export function writeHosts(text) {
  const tmp = `/etc/.hosts.auto-hosts.${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o644 });
  fs.renameSync(tmp, HOSTS);
}
