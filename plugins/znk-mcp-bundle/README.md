# znk-mcp-bundle

A DeepSeek Harness **configuration-only bundle** that connects the
[znk-mcp](https://www.npmjs.com/package/znk-mcp) MCP server — the ZNKernel-II
geometry and adjudication tool layer — to DSH.

Enabling it registers the shipped `@deepseek-ai/dsh-mcp-client` with a `stdio`
transport that starts `launch.cjs`, which runs the `znk-mcp` server vendored in
this package's `node_modules`. The agent then gains tools named
`mcp__znk__<tool>`.

## Tools

`znk_create`, `znk_boolean`, `znk_describe`, `znk_topology`, `znk_import`,
`znk_export`, `znk_sketch_solve`, `znk_capabilities`, `znk_adjudicate`,
`znk_adjudicate_rules`.

Adjudication is three-valued: `allow`, `reject`, `cannot_judge`.
`cannot_judge` means **UNDECIDED** and is never reconciled into `allow`.

## Demo mode by default

The shipped patch sets `ZNK_DEMO=1`, which needs no kernel and no license:

| Tool | In demo mode |
|---|---|
| `znk_adjudicate` | replays recorded samples `C01`, `C05`, `C06` |
| `znk_adjudicate_rules` | lists the rules present in those samples |
| `znk_capabilities` | lists the recorded samples |
| all others | return a demo notice |

For the full engine, override the row in your profile's `cordis.patch.yml`.
A matching `id` replaces the **entire** `config`, so restate every key:

```yaml
- id: znk-mcp
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: znk
    transport: stdio
    command: 'C:\Program Files\nodejs\node.exe'
    args: ['-e', "require('znk-mcp-bundle/launch.cjs')"]
    cwd: 'C:\Users\Admin\.dsh\profiles\desktop'
    env:
      ZNK2_CLI: 'C:\path\to\znk2_cli.exe'
      ZNK2_LICENSE_FILE: 'C:\path\to\znk2.lic'
    toolCallTimeoutMs: 180000
    startupTimeoutMs: 120000
    failOnStartupError: true
```

## Why the patch pins Node.js instead of using `npx`

On this host Node.js is installed at `C:\Program Files\nodejs` but that
directory is absent from the DSH process `PATH`, so `command: npx` fails and the
client reports:

```
mcp-client(znk): initial connection or tool synchronization failed
SdkError: Connection closed
```

Pinning the interpreter and reaching the server through this package's own name
avoids both that failure and any registry lookup at startup.

## Requirements

- Node.js 18 or newer at `C:\Program Files\nodejs\node.exe`; edit `command` if
  yours lives elsewhere.
- `engines.dsh`: `>=0.2.2-rc.5 <0.3.0`.

## Limits

- `toolCallTimeoutMs` is 180 s and `startupTimeoutMs` is 120 s.
- `failOnStartupError: true` means a missing Node.js rejects activation instead
  of silently yielding no tools.
- `cwd` is required: when omitted the client uses an empty working directory and
  the bare package specifier cannot resolve.
- No data leaves the machine except the local MCP child process.
- Disabling the bundle unregisters every `mcp__znk__*` tool.

## Files

```
package.json       manifest; declares dsh.bundle.patch, dependencies, engines.dsh
cordis.patch.yml   the layer: one insert row for @deepseek-ai/dsh-mcp-client
launch.cjs         stdio launcher; resolves vendored znk-mcp from this package
locale/en.json     English title and description
locale/zh.json     Chinese title and description
icon.svg           ZNK brand mark (original geometry, 1576 B)
```

License: MIT.
