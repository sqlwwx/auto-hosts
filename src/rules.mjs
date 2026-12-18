/**
 * 纯解析函数：配置规则拆解、IPv4 判断、段补全。无文件读写、无网络探测。
 */

import { RULES_FILE, log } from './config.mjs';

/**
 * @typedef {Object} DirectRule
 * @property {string} ip 直连地址
 * @property {string[]} names 域名列表
 * @property {number|null} port 可选端口
 * @property {number} prio 优先级：全局 0、连接段 1
 */

/**
 * @typedef {Object} AliasRule
 * @property {string} alias 待解析的别名域名
 * @property {string} target 写入 hosts 的目标域名
 * @property {number|null} port 可选端口
 * @property {number} prio 优先级：全局 0、连接段 1
 */

/**
 * @typedef {Object} ParsedRules
 * @property {Array<DirectRule|AliasRule>} active 当前网络生效的规则
 * @property {Array<DirectRule|AliasRule>} stale 其它网络段内的规则（只用于统计/清理）
 */

/**
 * 判断字符串是否为点分十进制 IPv4（不校验每段取值）。
 * @param {string} s 待判断字符串
 * @returns {boolean} 形如 `a.b.c.d` 返回 true
 */
export const isIPv4 = (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s);

/**
 * 拆行首的 `地址[:端口]`：无端口时 port 为 null；端口非法返回 null。
 * @param {string} token 配置行首 token
 * @returns {{host: string, port: number|null}|null} 地址与端口；端口非法为 null
 */
export function parseEndpoint(token) {
  const m = token.match(/^(.*):([^:]*)$/);
  if (!m) return { host: token, port: null };
  if (!m[1] || !/^\d{1,5}$/.test(m[2])) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1], port };
}

/**
 * 解析配置文件：无段头视为全局；只把「全局段 + 当前连接段」放进 active。
 * 段头支持逗号并列多个连接名（`[wwx_home, wwx_home-5G]`），任一匹配即生效。
 * @param {string} text 配置文件全文
 * @param {string} conn 当前连接名（`down` 事件传空串）
 * @returns {ParsedRules} 生效规则与其它网络段内的规则
 */
export function parseRules(text, conn) {
  /** @type {ParsedRules} */
  const result = { active: [], stale: [] };
  let inSection = false;
  /** @type {string[]} 当前段声明的连接名 */
  let section = [];

  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim() || line.trimStart().startsWith('#')) continue;

    const head = line.match(/^\s*\[(.*)\]\s*$/);
    if (head) {
      inSection = true;
      section = head[1].split(',').map((s) => s.trim()).filter(Boolean);
      continue;
    }

    const tokens = line.replace(/#.*$/, '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 2) continue;

    const ep = parseEndpoint(tokens[0]);
    if (!ep) {
      log(`invalid endpoint: ${tokens[0]} (${RULES_FILE})`);
      continue;
    }

    const live = !inSection || section.includes(conn);
    const bucket = live ? result.active : result.stale;
    const prio = inSection ? 1 : 0;
    if (isIPv4(ep.host)) bucket.push({ ip: ep.host, names: tokens.slice(1), port: ep.port, prio });
    else bucket.push({ alias: ep.host, target: tokens[1], port: ep.port, prio });
  }
  return result;
}

/**
 * 配置里没有当前网络的段时，在末尾补一个空段，方便直接填规则。
 * 段头可逗号并列多个连接名，因此要检查 conn 是否出现在任一段的名单里。
 * @param {string} text 配置全文
 * @param {string} conn 当前连接名
 * @returns {string} 新配置；已有该段时原样返回
 */
export function ensureSection(text, conn) {
  const known = text
    .split('\n')
    .map((l) => l.match(/^\s*\[(.*)\]\s*$/))
    .filter(Boolean)
    .flatMap((m) => m[1].split(',').map((s) => s.trim()));
  if (known.includes(conn)) return text;
  let out = text;
  if (out.length && !out.endsWith('\n')) out += '\n';
  if (out.length) out += '\n';
  return `${out}[${conn}]\n`;
}
