#!/usr/bin/env node
/*
 * stdio launcher for the vendored znk-mcp server.
 *
 * Why a launcher instead of `command: npx` in cordis.patch.yml: on hosts where
 * DSH was launched without the Node.js directory on PATH, spawning `npx` fails
 * and the MCP client reports "initial connection or tool synchronization
 * failed / Connection closed". This bundle therefore pins the Node.js
 * interpreter and resolves the server from the bundle's own node_modules, so a
 * launch needs no PATH entry and no registry lookup.
 *
 * server.cjs starts its stdio transport only under `require.main === module`,
 * so it is spawned as a child process rather than require()d. This launcher
 * forwards its own stdio to the child, proxies termination, and exits with the
 * child's status.
 */
'use strict'

const path = require('node:path')
const { spawn } = require('node:child_process')
const { createRequire } = require('node:module')

const bundleRoot = path.resolve(__dirname)
const requireFromBundle = createRequire(path.join(bundleRoot, 'package.json'))
const serverPath = requireFromBundle.resolve('znk-mcp/server.cjs')

const child = spawn(process.execPath, [serverPath, ...process.argv.slice(2)], {
  cwd: bundleRoot,
  env: process.env,
  stdio: 'inherit',
})

const forward = (signal) => {
  if (!child.killed) child.kill(signal)
}
child.on('error', (error) => {
  process.stderr.write(`[znk-mcp-launch] failed to start server: ${error.message}\n`)
  process.exit(1)
})
child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code === null ? 1 : code)
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => forward(signal))
}
