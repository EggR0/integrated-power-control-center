# Integrated Power Control Center

IPCC는 IDE 없이 실행할 수 있는 Tauri 관제 앱입니다. 제공자별 쿼터, 로컬 연산 상태, 에이전트 작업과 승인을 표시합니다. [IDE 확장 IP](https://github.com/EggR0/integrated-power)와 함께 실행하면 같은 로컬 브로커를 사용할 수 있습니다.

## 설치와 실행

1. [IPCC v0.16.0 릴리스](https://github.com/EggR0/integrated-power-control-center/releases/tag/v0.16.0)에서 Windows x64 `-setup.exe`를 받아 실행합니다.
2. **Integrated Power Control Center**를 엽니다. 설치 파일에는 브로커와 브로커용 Node 런타임이 포함됩니다. 기본 브로커 주소는 `127.0.0.1:37241`입니다.
3. 쿼터 화면에서 제공자가 보고한 5시간·주간 잔여량과 리셋 시간을 확인합니다. prewarm 메시지에는 대상 한도와 브로커의 타이머 확인 결과가 표시됩니다.
4. 작업 큐와 승인 화면에서 작업을 관리합니다. Codex·Agy 실행은 해당 CLI와 로그인이 필요하며, 로컬 모델은 Ollama 또는 vLLM에 연결합니다.

## 호스트 연동

- Claude Desktop에는 설치본의 MCP stdio 서버를 연결할 수 있습니다. [설정 가이드](integrations/claude/README.ko.md)
- ChatGPT의 커스텀 MCP 연결에는 사용자가 설정한 HTTPS Secure MCP Tunnel이 필요합니다. [설정 가이드](integrations/chatgpt/README.ko.md)
- 작업 데이터는 로컬 암호화 원장에 보관합니다.

## 개발 및 패키징

Node.js 22.13 이상, npm, Rust stable, 플랫폼별 Tauri 빌드 도구가 필요합니다. Windows에는 C++ Build Tools와 Windows SDK를 설치합니다. [동일 버전 IP 소스](https://github.com/EggR0/integrated-power/tree/v0.16.0)의 `packages/vscode-extension`에서 의존성을 설치하고 `npm run compile`로 브로커를 빌드합니다.

이 저장소에서 `INTEGRATED_POWER_BROKER_PACKAGE`에 빌드된 `packages/vscode-extension/out/broker`의 절대 경로를 설정한 뒤 실행합니다.

```powershell
npm ci
npm run tauri:build -- --bundles nsis
npm run verify:package
```

개발 모드로 실행할 때는 같은 브로커 경로를 설정하고 `npm run tauri:dev`를 사용합니다.

[English](README.md) · [릴리스](https://github.com/EggR0/integrated-power-control-center/releases) · [Apache License 2.0](LICENSE)
