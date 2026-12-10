# Integrated Power Control Center

[![Release](https://img.shields.io/github/v/release/EggR0/integrated-power-control-center?label=IPCC%20Release)](https://github.com/EggR0/integrated-power-control-center/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

Integrated Power Control Center (IPCC) is a Tauri desktop app for monitoring AI quotas, local compute, and agent jobs. It connects to a local broker, with or without the [Integrated Power IDE extension (IP)](https://github.com/EggR0/integrated-power).

## Install and use

1. Download the Windows x64 `-setup.exe` from [IPCC v0.16.0](https://github.com/EggR0/integrated-power-control-center/releases/tag/v0.16.0) and run the installer.
2. Open **Integrated Power Control Center**. The desktop package includes the broker and the Node runtime it uses. The default broker address is `127.0.0.1:37241`.
3. Open the quota view to see reported 5-hour and weekly usage windows. Prewarm messages identify the requested window and show whether the broker could confirm that its reset timer started.
4. Use the control center to queue jobs and review approval requests. Codex and Agy execution require their CLIs and sign-in. Local model execution uses an Ollama or vLLM endpoint.

## Host integrations

- Claude Desktop can use the packaged stdio MCP server. [Claude Desktop setup](integrations/claude/README.ko.md)
- ChatGPT custom MCP uses an HTTPS endpoint through a user-configured Secure MCP Tunnel when available. [ChatGPT setup](integrations/chatgpt/README.ko.md)
- The broker offers MCP, A2A, and task events over its supported local endpoints. Task data is stored in the local encrypted ledger.

## Build from source

Use Node.js 22.13 or later, npm, Rust stable, and the platform's Tauri build tools. On Windows, install the Visual Studio C++ build tools with a Windows SDK. Build the broker from the same version of the [Integrated Power source](https://github.com/EggR0/integrated-power/tree/v0.16.0) using `npm run compile` in `packages/vscode-extension` after installing the extension dependencies.

In this repository, set `INTEGRATED_POWER_BROKER_PACKAGE` to the absolute path of that build's `packages/vscode-extension/out/broker` directory, then run:

```powershell
npm ci
npm run tauri:build -- --bundles nsis
npm run verify:package
```

The development entry point is `npm run tauri:dev` with the same broker package configured.

[한국어 설명](README.ko.md) · [Releases](https://github.com/EggR0/integrated-power-control-center/releases) · [Apache License 2.0](LICENSE)
