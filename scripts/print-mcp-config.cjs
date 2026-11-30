#!/usr/bin/env node
'use strict';
/*
 * T-1160: print a ready-to-paste MCP client config for the current platform.
 * Why: on Windows "command":"npx" spawns the npx.cmd shim and many clients
 * report ENOENT/EINVAL before the server ever starts. This helper resolves the
 * absolute node + server paths and shows the cmd /c fallback.
 *
 * Usage: node scripts/print-mcp-config.cjs   (or: npx -y znk-mcp@0.1.6 config)
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const IS_WIN = process.platform === 'win32';
const CLI_BIN = IS_WIN ? 'znk2_cli.exe' : 'znk2_cli';

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}
function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}
function findOnPath(name) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = IS_WIN ? (path.extname(name) ? [''] : ['.exe', '.cmd', '.bat', '']) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const cand = path.join(dir, name + ext);
      if (isFile(cand)) return cand;
    }
  }
  return '';
}
function findCli() {
  const configured = String(process.env.ZNK2_CLI || '').trim();
  if (configured) {
    let cand = expandHome(configured);
    if (!path.isAbsolute(cand) && (cand.includes('/') || cand.includes('\\'))) cand = path.resolve(cand);
    if (isFile(cand)) return cand;
    if (!cand.includes(path.sep) && !cand.includes('/') && !cand.includes('\\')) {
      const found = findOnPath(cand);
      if (found) return found;
    }
    return '';
  }
  for (const guess of [path.join(process.cwd(), CLI_BIN), path.join(__dirname, '..', CLI_BIN), path.join(__dirname, '..', 'znk', CLI_BIN)]) {
    if (isFile(guess)) return guess;
  }
  return findOnPath(CLI_BIN);
}

const server = path.resolve(__dirname, '..', 'server.cjs');
const node = process.execPath;
const cli = findCli();
const ready = Boolean(cli);
const env = {
  ZNK2_CLI: cli || '<absolute path to ' + CLI_BIN + '>',
  ZNK2_LICENSE_FILE: '<absolute path to customer.lic>',
  ZNK2_REVOKE_LIST: '<optional: absolute path to REVOKE-1.txt>',
};
const config = { mcpServers: { znk: { command: node, args: [server], env } } };
const out = {
  platform: process.platform,
  node,
  server,
  ready,
  cli_found: cli || null,
  note: IS_WIN
    ? 'Windows: do NOT put "command":"npx" in the MCP client config; npx is a .cmd shim and fails with ENOENT/EINVAL. Use the config below (node + absolute server.cjs), or the cmd /c fallback.'
    : 'macOS/Linux: npx is executable directly; the config below avoids npx and pins the absolute paths.',
};
if (ready) {
  out.recommended = config;
} else {
  // Not ready: keep the shape, but do not call placeholders "recommended".
  out.template = config;
  out.missing_cli = 'ZNK2 CLI not found. The kernel binary is not in this package; request the distribution + a trial license at https://github.com/haidi-ai/znk-mcp/issues/new?template=trial-request.yml (or email huishanzhao@126.com, subject "ZNK 评估试用申请"), then set ZNK2_CLI to the absolute path of ' + CLI_BIN + '.';
  out.next = 'Get the CLI + trial license (link above), or run the recorded demo with no CLI: ZNK_DEMO=1 npx -y znk-mcp@0.1.6';
}
if (IS_WIN) {
  out.windows_cmd_c_fallback = { mcpServers: { znk: { command: 'cmd', args: ['/c', 'npx', '-y', 'znk-mcp@0.1.6'], env } } };
}
process.exitCode = ready ? 0 : 2;
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
