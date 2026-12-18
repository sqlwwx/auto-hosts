#!/usr/bin/env node
/**
 * auto-hosts：按「当前连接的网络 + 可达性」维护 /etc/hosts 里的一段托管槽位。
 *
 * 配置 `__HOME__/.local/etc/auto-hosts/hosts-auto.rules`，单文件用 `[连接名]` 分段：
 * - 无段头的行：全局规则，任何网络都生效
 * - `[wwx_home]` 段内：仅当 NM 当前连接名严格等于 `wwx_home` 时生效
 *
 * 每行两种写法（行首地址后可跟 `:端口`，带端口时要求 ping 通且 TCP 端口可连接）：
 * - `IP[:端口] 域名`：直连，该 IP 可达才写入槽位
 * - `域名A[:端口] 域名B`：别名，系统解析出 A 的 IP，写入 `IP_A 域名B`（B 指向 A 的地址）
 *
 * 只改 `# >>> auto-hosts managed block >>>` 与 `<<<` 之间的行，槽位外一律不动。
 * 非当前网络的段内条目会被清出槽位；连上新网络时自动在配置末尾追加空的 `[连接名]` 段。
 * 仅支持 IPv4。
 *
 * 用法：
 * - `auto-hosts status`：看当前网卡 / 连接名 / 生效规则 / hosts 槽位内容（免 sudo）
 * - `sudo auto-hosts apply`：按当前网络立即应用
 * - dispatcher 调用：`auto-hosts <网卡> <up|down>`
 *
 * @module auto-hosts
 */

import fs from 'node:fs';
import dns from 'node:dns/promises';
import net from 'node:net';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

/** @type {string} 被托管的 hosts 文件 */
const HOSTS = '/etc/hosts';
/** @type {string} 用户配置目录；`__HOME__` 由 install.sh 在安装时替换 */
const CONF_DIR = '__HOME__/.local/etc/auto-hosts';
/** @type {string} 规则配置文件 */
const RULES_FILE = `${CONF_DIR}/hosts-auto.rules`;
/** @type {string} 托管槽位起始标记 */
const MARK_START = '# >>> auto-hosts managed block >>>';
/** @type {string} 托管槽位结束标记 */
const MARK_END = '# <<< auto-hosts managed block <<<';
/** @type {string} syslog 标签 */
const TAG = 'auto-hosts';
/** @type {Set<string>} dispatcher 事件白名单：up/down 之外，网络就绪后的变更事件也触发重算 */
const EVENTS = new Set(['up', 'down', 'dns-change', 'connectivity-change', 'dhcp4-change']);
/** @type {RegExp} 不处理的网卡（回环、tailscale、容器与网桥） */
const SKIP_IFACE = /^(lo|tailscale0|docker0|veth.*|br-.*)$/;

/**
 * 直连规则。
 * @typedef {Object} DirectRule
 * @property {string} ip 要写入的 IPv4 地址
 * @property {string[]} names 该地址负责解析的域名
 * @property {number|null} [port] 需检测的 TCP 端口；null/缺省表示只 ping
 * @property {number} [prio] 来源优先级：0 = 全局段，1 = 连接段（大的胜）
 */

/**
 * 别名规则：解析 `alias` 的地址，写给 `target`。
 * @typedef {Object} AliasRule
 * @property {string} alias 被解析的域名（取它的地址）
 * @property {string} target 最终写入 hosts 的域名
 * @property {number|null} [port] 需检测的 TCP 端口（检测解析出的地址）
 * @property {number} [prio] 来源优先级：0 = 全局段，1 = 连接段
 */

/**
 * 规则解析结果。
 * @typedef {Object} ParsedRules
 * @property {Array<DirectRule|AliasRule>} active 当前网络生效的规则
 * @property {Array<DirectRule|AliasRule>} stale 其它网络段内的规则（只用于统计/清理）
 */

/**
 * 写 syslog：异步、不等待、失败忽略——日志不该影响主流程。
 * @param {string} msg 日志内容
 * @returns {void}
 */
const log = (msg) => {
  execFile('logger', ['-t', TAG, msg], () => {});
};

/**
 * 判断字符串是否为点分十进制 IPv4（不校验每段取值）。
 * @param {string} s 待判断字符串
 * @returns {boolean} 形如 `a.b.c.d` 返回 true
 */
const isIPv4 = (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s);

/**
 * 拆行首的 `地址[:端口]`：无端口时 port 为 null；端口非法返回 null。
 * @param {string} token 配置行首 token
 * @returns {{host: string, port: number|null}|null} 地址与端口；端口非法为 null
 */
function parseEndpoint(token) {
  const m = token.match(/^(.*):([^:]*)$/);
  if (!m) return { host: token, port: null };
  if (!m[1] || !/^\d{1,5}$/.test(m[2])) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1], port };
}

/**
 * 执行外部命令并返回标准输出；任何失败（含超时）都返回空串。
 * @param {string} cmd 命令名
 * @param {string[]} args 参数列表
 * @returns {Promise<string>} stdout，失败为空串
 */
async function sh(cmd, args) {
  try {
    const { stdout } = await execFileP(cmd, args, { timeout: 5000 });
    return stdout;
  } catch {
    return '';
  }
}

/**
 * 取默认路由的出口网卡（手动执行时 dispatcher 不会传网卡名）。
 * @returns {Promise<string>} 网卡名；无默认路由返回空串
 */
async function defaultIface() {
  const out = await sh('ip', ['route', 'show', 'default']);
  const m = out.match(/\bdev\s+(\S+)/);
  return m ? m[1] : '';
}

/**
 * 取当前业务网卡：优先默认路由出口；若出口被 `SKIP_IFACE` 排除（如 tailscale 出口），
 * 退回 NetworkManager 里第一个已连接的非排除设备。
 * @returns {Promise<string>} 网卡名；找不到返回空串
 */
async function activeIface() {
  const route = await defaultIface();
  if (route && !SKIP_IFACE.test(route)) return route;

  const out = await sh('nmcli', ['-t', '-f', 'DEVICE,TYPE,STATE', 'device', 'status']);
  for (const line of out.split('\n')) {
    const [dev = '', , state = ''] = line.split(':');
    if (dev && state === 'connected' && !SKIP_IFACE.test(dev)) return dev;
  }
  return route;
}

/**
 * 查询网卡当前的 NetworkManager 连接名。
 * @param {string} iface 网卡名
 * @returns {Promise<string>} 连接名；nmcli 不可用或未连接返回空串
 */
async function connectionName(iface) {
  if (!iface) return '';
  const out = await sh('nmcli', ['-t', '-f', 'GENERAL.CONNECTION', 'device', 'show', iface]);
  const m = out.match(/^GENERAL\.CONNECTION:(.*)$/m);
  // nmcli 的 -t 模式会把值里的 ':' 转义成 '\:'
  return m ? m[1].replace(/\\:/g, ':').trim() : '';
}

/**
 * 解析配置文件：无段头视为全局；只把「全局段 + 当前连接段」放进 active。
 * 段头支持逗号并列多个连接名（`[wwx_home, wwx_home-5G]`），任一匹配即生效。
 * @param {string} text 配置文件全文
 * @param {string} conn 当前连接名（`down` 事件传空串）
 * @returns {ParsedRules} 生效规则与其它网络段内的规则
 */
function parseRules(text, conn) {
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
 * 判断 IPv4 是否可达（单次 ICMP，2.5 秒无响应即视为不可达）。
 * @param {string} ip 目标地址
 * @returns {Promise<boolean>} 能 ping 通返回 true
 */
async function reachable(ip) {
  try {
    await execFileP('ping', ['-c', '1', '-W', '1', ip], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

/**
 * 判断 TCP 端口是否可连接（1500ms 超时；握手成功即可，不做应用层探测）。
 * @param {string} ip 目标 IPv4
 * @param {number} port 目标端口
 * @returns {Promise<boolean>} 可连接返回 true
 */
function portOpen(ip, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: ip, port, timeout: 1500 });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

/**
 * 探测地址是否可达：先 ping，带端口时再 TCP connect。
 * @param {string} ip IPv4 地址
 * @param {number|null} port 可选端口
 * @returns {Promise<{ok: boolean, reason: string}>} 不通时 reason 为失败原因
 */
async function probe(ip, port) {
  if (!(await reachable(ip))) return { ok: false, reason: 'ping failed' };
  if (port != null && !(await portOpen(ip, port))) return { ok: false, reason: `port ${port} closed` };
  return { ok: true, reason: '' };
}

/**
 * 把一行拆成 `[地址, 域名...]`；空行、注释、少于两个字段返回 null。
 * @param {string} line hosts 文件里的一行
 * @returns {string[]|null} 字段数组
 */
const tokensOf = (line) => {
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
function renderHosts(text, blockLines) {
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
function writeHosts(text) {
  const tmp = `/etc/.hosts.auto-hosts.${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o644 });
  fs.renameSync(tmp, HOSTS);
}

/**
 * 配置里没有当前网络的段时，在末尾补一个空段，方便直接填规则。
 * 段头可逗号并列多个连接名，因此要检查 conn 是否出现在任一段的名单里。
 * @param {string} text 配置全文
 * @param {string} conn 当前连接名
 * @returns {string} 新配置；已有该段时原样返回
 */
function ensureSection(text, conn) {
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

/**
 * 计算当前网络应写入槽位的行。
 *
 * 优先级（见 docs 5.1）：以**域名**为单位收集候选——连接段 > 全局、段内后者胜。
 * 检测不通过（ping 不通，或带端口时端口连不上）的候选视为不适用，按优先级依次尝试下一条；
 * 所有候选都不通过时该域名不写入，交由 MagicDNS。端口只是检测条件，不代表优先级。
 *
 * @param {string} conn 当前连接名
 * @returns {Promise<string[]>} 形如 `IP 域名` 的行，一行一个域名
 */
async function buildBlock(conn) {
  const text = fs.readFileSync(RULES_FILE, 'utf8');
  const { active } = parseRules(text, conn);
  const { selected } = await evaluateRules(active);
  return [...selected].map(([name, { ip }]) => `${ip} ${name}`);
}

/**
 * 评估规则：解析别名、逐条探测，并按域名优先级选出最终写入的地址。
 * buildBlock 与 status 共用，保证「写入记录」与「status 显示」完全一致。
 * @param {Array<DirectRule|AliasRule>} rules 当前网络生效的规则（别名尚未解析）
 * @returns {Promise<{
 *   details: Array<{rule: Object, endpoint: string, names: string[], ip: string|null, ok: boolean, reason: string}>,
 *   selected: Map<string, {ip: string, detailIndex: number}>
 * }>} 每条规则的探测结果，以及域名 → 胜出规则
 */
async function evaluateRules(rules) {
  /** @type {Array<{rule: Object, endpoint: string, names: string[], ip: string|null, ok: boolean, reason: string}>} */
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
 * `status` 子命令：打印网卡、连接名、各段、生效规则与 hosts 槽位内容，不做任何写入。
 * @returns {Promise<number>} 退出码
 */
async function cmdStatus() {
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
async function run(iface, event) {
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
async function main() {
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
