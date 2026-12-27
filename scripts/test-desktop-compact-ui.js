const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const dist = path.join(root, "dist");
const sourceHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
const sourceMain = fs.readFileSync(path.join(root, "src", "main.js"), "utf8");
const tasksMarkup = sourceHtml.slice(sourceHtml.indexOf('id="view-tokens"'), sourceHtml.indexOf('id="view-settings"'));
const settingsStart = sourceHtml.indexOf('id="view-settings"');
const settingsMarkup = sourceHtml.slice(settingsStart, sourceHtml.indexOf("<!-- External quota providers -->", settingsStart));
assert(!tasksMarkup.includes("ai-ops-manager-card"), "AI Ops management belongs in Settings, not Tasks");
assert(settingsMarkup.includes("ai-ops-manager-card"), "AI Ops management must be visible in Settings");
for (const id of ["ai-ops-manager-title", "ai-ops-endpoint", "ai-ops-manager-status"]) {
  assert.equal((sourceHtml.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, `${id} must not be duplicated`);
}
assert(sourceMain.includes('session.audit_status === "reviewed"'), "only reviewed AI Ops sessions count as completed");
assert(sourceMain.includes('session.audit_status !== "reviewed"'), "all not-yet-reviewed states stay in the active work list");
assert(sourceMain.includes('item.window === "weekly" ? "주간 (168h)" : item.window === "5h" ? "5시간" : ""'), "prewarm notification headings must distinguish known windows without mislabeling legacy events");
const chrome = [
  process.env.CHROME_BIN,
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((candidate) => candidate && fs.existsSync(candidate));
if (!chrome) throw new Error("Set CHROME_BIN to run the desktop compact-width regression.");
if (!fs.existsSync(path.join(dist, "index.html"))) throw new Error("Build the desktop UI before running this test.");

const capabilities = ["tasks.read", "tasks.write", "approvals.read", "tokens.read", "workspaces.read", "runs.read", "metrics.localLlm.read", "quota.settings.read", "quota.settings.write", "quota.notifications.claim", "quota.prewarm"];
const tokenStatus = {
  antigravityPercentage: 100, antigravityTokensLeft: 1000, antigravityMax: 1000, antigravityResetTime: "2020-01-01T00:00:00Z",
  antigravityWeeklyPercentage: 100, antigravityWeeklyTokensLeft: 10000, antigravityWeeklyMax: 10000, antigravityWeeklyResetTime: "2020-01-01T00:00:00Z",
  argonWeeklyPercentage: 100, argonWeeklyResetTime: "2020-01-01T00:00:00Z",
  opusPercentage: 100, opusTokensLeft: 1000, opusMax: 1000, opusResetTime: "2020-01-01T00:00:00Z",
  opusWeeklyPercentage: 100,
  codexPercentage: 100, codexTokensLeft: 1000, codexMax: 1000, codexResetTime: "2020-01-01T00:00:00Z",
  codexWeeklyPercentage: 100, codexWeeklyTokensLeft: 10000, codexWeeklyMax: 10000, codexWeeklyResetTime: "2020-01-01T00:00:00Z",
  claudePercentage: 45, claudeTokensLeft: 450, claudeMax: 1000, claudeWeeklyPercentage: 62, claudeWeeklyTokensLeft: 6200, claudeWeeklyMax: 10000,
  lastSync: new Date().toISOString(), localComputeStatus: { endpointHealth: "offline", loadedModels: [], gpus: [] }, activity: [],
};
const settings = {
  ok: true, revision: 1, initialized: true, source: "fixture", errors: [],
  settings: { pollIntervalMs: 60000, notifyOnFull: true, prewarmModes: { antigravity: "click", opus: "click", codex: "click" }, weeklyPrewarmModes: { antigravity: "click", opus: "click", codex: "click" }, notifications: Object.fromEntries(["antigravityGemini5h", "antigravityGeminiWeekly", "antigravityClaude5h", "antigravityClaudeWeekly", "chatgpt5h", "chatgptWeekly", "claude5h", "claudeWeekly"].map((key) => [key, true])) },
};
const aiOpsSessions = [
  { session_id: "audit-4", native_id: "internal-audit-4", provider: "openai.codex.app", tool: "Codex Desktop", project_name: "Project Delta", model: "gpt-6-sol", audit_status: "reviewed", audit_eligible: false, last_activity_at: "2026-12-03T14:00:00Z", review_summary: { review_date: "2026-12-03", should_save: true, task_type: "coding", has_mistake: true, mistake: "초기 테스트를 누락했습니다.", prevention: "변경 후 해당 경로를 확인합니다.", knowledge: ["재현 경로를 먼저 고정합니다."] } },
  { session_id: "audit-3", native_id: "internal-audit-3", provider: "hermes", tool: "Hermes", project_name: "Project Gamma", model: "qwen3.8:27b", audit_status: "reviewed", audit_eligible: false, last_activity_at: "2026-12-02T14:00:00Z", review_summary: { review_date: "2026-12-02", should_save: true, task_type: "research", has_mistake: false, mistake: "", prevention: "", knowledge: ["공식 자료를 우선 확인했습니다."] } },
  { session_id: "audit-2", native_id: "internal-audit-2", provider: "google.antigravity.ide", tool: "Antigravity IDE", project_name: "Project Beta", model: "gemini-4-neon-high", audit_status: "reviewed", audit_eligible: false, last_activity_at: "2026-12-01T14:00:00Z", review_summary: { review_date: "2026-12-01", should_save: false, task_type: "coding", has_mistake: false, mistake: "", prevention: "", knowledge: [] } },
  { session_id: "audit-1", native_id: "internal-audit-1", provider: "hermes", tool: "Hermes", project_name: "Old Project", model: "qwen3.8:27b", audit_status: "reviewed", audit_eligible: false, last_activity_at: "2026-11-20T14:00:00Z", review_summary: { review_date: "2026-11-20", should_save: true, task_type: "research", has_mistake: false, mistake: "", prevention: "", knowledge: ["과거 감리"] } },
  { session_id: "audit-active", native_id: "internal-active", provider: "hermes", tool: "Hermes", project_name: "Project Active", model: "qwen3.8:27b", audit_status: "waiting_terminal_grace", audit_eligible: false, last_activity_at: "2026-12-03T14:00:00Z", review_summary: null },
];
const hubOverview = {
  schemaVersion: 1,
  config: { customVaultPath: "", customTodoFilePath: "", disabledConnectors: [], autoSyncMarkdown: true },
  ecosystem: {
    scannedAt: new Date().toISOString(), platform: "win32",
    connectors: [
      { id: "openclaw", label: "OpenClaw (Discord/Telegram Bridge)", category: "messenger", state: "ready", protocol: "acp", enabled: true, details: "ACP 127.0.0.1:37241" },
      { id: "hermes-agent", label: "Hermes Agent (NousResearch)", category: "harness", state: "ready", protocol: "openai-v1", enabled: true, details: "Reasoning harness" },
      { id: "opencodex", label: "OpenCodex (Writer-Critic Harness)", category: "harness", state: "ready", protocol: "cli", enabled: true, details: "Codex CLI" },
      { id: "obsidian-local-rest-api", label: "Obsidian Local REST API", category: "knowledge_vault", state: "ready", protocol: "rest", endpoint: "https://127.0.0.1:27124", enabled: true },
      { id: "docling", label: "Docling / MinerU (OCR Ingestion)", category: "document_media", state: "ready", protocol: "cli", enabled: true },
    ],
    vaults: [
      { path: "D:\\obsidian\\vault", name: "vault", source: "obsidian_registry", installedPlugins: ["smart-connections", "obsidian-linter"], enabledPlugins: ["smart-connections", "obsidian-linter"] },
    ],
    activeTodoFilePath: "D:\\obsidian\\vault\\Todo.md",
  },
  todos: [
    {
      id: "todo-1", blockId: "^todo1", title: "통합 관제 테스트 작업", rawText: "- [ ] 통합 관제 테스트 작업",
      status: "ready", domain: "core", privacyTier: "strictly_local", category: "coding", urgencyScore: 1, ambiguityScore: 0.1,
      clarificationQuestions: [], contextNotes: [], allowManualCredit: false, originChannel: "dashboard",
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    },
    {
      id: "todo-2", blockId: "^todo2", title: "모호한 요청 검증", rawText: "- [?] 모호한 요청 검증",
      status: "needs_clarification", domain: "private", privacyTier: "strictly_local", category: "research", urgencyScore: 2, ambiguityScore: 0.6,
      clarificationQuestions: [{ id: "q1", question: "검증 대상 모델은 무엇입니까?", options: ["Gemini", "Codex", "Claude"] }],
      contextNotes: [], allowManualCredit: true, originChannel: "markdown",
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    },
  ],
  playbooks: [
    {
      category: "coding", label: "소프트웨어 엔지니어링",
      episodic: [{ id: "ep-1", summary: "UI 컴팩트 레이아웃 안정화", recordedAt: new Date().toISOString() }],
      semantic: [{ id: "sem-1", preference: "No innerHTML", rationale: "XSS 방지 및 테스트 무결성", recordedAt: new Date().toISOString() }],
      procedural: [{ id: "proc-1", trigger: "UI 컴포넌트 추가", rule: "120px 너비 회귀 테스트 필수", recordedAt: new Date().toISOString() }],
      updatedAt: new Date().toISOString(),
    },
  ],
};
const prewarmRequests = [];
let tokenFixtureMode = "normal";

const broker = http.createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "content-type");
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/__fixture/tokens/fail") { tokenFixtureMode = "failed"; response.writeHead(200).end("{}"); return; }
  if (url.pathname === "/__fixture/tokens/recover") { tokenFixtureMode = "zero"; response.writeHead(200).end("{}"); return; }
  if (url.pathname === "/__fixture/tokens/multi-split") { tokenFixtureMode = "multi-split"; response.writeHead(200).end("{}"); return; }
  if (url.pathname === "/__fixture/tokens/multi-same") { tokenFixtureMode = "multi-same"; response.writeHead(200).end("{}"); return; }
  if (url.pathname === "/__fixture/tokens/refreshing") { tokenFixtureMode = "refreshing"; response.writeHead(200).end("{}"); return; }
  if (url.pathname === "/v1/tokens/status" && tokenFixtureMode === "failed") { response.writeHead(500).end(JSON.stringify({ ok: false, errors: ["fixture quota source failed"] })); return; }
  let body;
  if (request.method === "POST") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { body = {}; }
  }
  let result = {};
  if (url.pathname === "/health") result = { ok: true, service: "integrated-power-broker", schemaVersion: 2, capabilities };
  else if (url.pathname === "/v1/capabilities") result = { capabilities };
  else if (url.pathname === "/v1/tasks") result = { ok: true, tasks: [], activeCount: 0, errors: [], source: "fixture" };
  else if (url.pathname === "/v1/approvals") result = { ok: true, approvals: [], errors: [], source: "fixture" };
  else if (url.pathname === "/v1/ai-ops/sessions") result = { ok: true, sessions: aiOpsSessions, errors: [], source: "fixture" };
  else if (url.pathname === "/v1/tokens/status") {
    let payload = tokenStatus;
    if (tokenFixtureMode === "zero") {
      payload = { ...tokenStatus, codexPercentage: 0, codexTokensLeft: 0, lastSync: new Date().toISOString() };
    } else if (tokenFixtureMode === "multi-split") {
      payload = {
        ...tokenStatus,
        activeAccountEmail: "ide@example.com",
        activeIdeAccountEmail: "ide@example.com",
        activeAgy2AccountEmail: "agy2@example.com",
        accounts: {
          "ide@example.com": { email: "ide@example.com", isIdeActive: true, isAgy2Active: false, antigravityPercentage: 92, antigravityWeeklyPercentage: 99.99833, opusPercentage: 90, opusWeeklyPercentage: 85 },
          "agy2@example.com": { email: "agy2@example.com", isIdeActive: false, isAgy2Active: true, antigravityPercentage: 79, antigravityWeeklyPercentage: 75, argonWeeklyPercentage: 80 },
        },
        lastSync: new Date().toISOString(),
      };
    } else if (tokenFixtureMode === "multi-same") {
      payload = {
        ...tokenStatus,
        activeAccountEmail: "both@example.com",
        activeIdeAccountEmail: "both@example.com",
        activeAgy2AccountEmail: "both@example.com",
        accounts: {
          "both@example.com": { email: "both@example.com", isIdeActive: true, isAgy2Active: true, antigravityPercentage: 84, antigravityWeeklyPercentage: 81, argonWeeklyPercentage: 90, opusPercentage: 77, opusWeeklyPercentage: 74 },
          "idle@example.com": { email: "idle@example.com", isIdeActive: false, isAgy2Active: false, antigravityPercentage: 100, antigravityWeeklyPercentage: 100, argonWeeklyPercentage: 100, opusPercentage: 100, opusWeeklyPercentage: 100 },
        },
        lastSync: new Date().toISOString(),
      };
    }
    result = { ok: true, forced: url.searchParams.has("force"), refreshing: tokenFixtureMode === "refreshing", tokenStatus: payload };
  }
  else if (url.pathname === "/v1/runs") result = { ok: true, runs: [], activeCount: 0, errors: [], source: "fixture" };
  else if (url.pathname === "/v1/metrics/local-llm") result = { ok: true, metrics: [], errors: [], source: "fixture" };
  else if (url.pathname === "/v1/workspaces") result = { ok: true, workspaces: [], errors: [], source: "fixture" };
  else if (url.pathname === "/v1/settings/quota" && request.method === "GET") result = settings;
  else if (url.pathname === "/v1/settings/quota" && request.method === "POST") result = { ...settings, revision: settings.revision + 1, settings: body?.settings || settings.settings };
  else if (url.pathname === "/v1/notifications/quota-refill") result = { ok: true, notifications: [], source: "fixture", errors: [] };
  else if (url.pathname === "/v1/tokens/prewarm") { if (request.method === "POST") prewarmRequests.push(body); result = { ok: true }; }
  else if (url.pathname === "/v1/autostart") result = { ok: true, enabled: false };
  else if (url.pathname === "/v1/logs") result = { ok: true, lines: [], path: "" };
  else if (url.pathname === "/v1/hub/overview") result = hubOverview;
  else if (url.pathname === "/v1/hub/ecosystem") result = hubOverview.ecosystem;
  else if (url.pathname === "/v1/hub/todos") result = { todos: hubOverview.todos };
  else if (url.pathname === "/v1/hub/playbooks") result = { playbooks: hubOverview.playbooks };
  else if (url.pathname === "/v1/hub/config" && request.method === "GET") result = hubOverview.config;
  else if (url.pathname === "/v1/hub/config" && (request.method === "PUT" || request.method === "POST")) result = { ...hubOverview.config, ...(body || {}) };
  else if (url.pathname === "/v1/hub/ingest" && request.method === "POST") result = { ok: true, todo: { id: "todo-new", ...body } };
  else if (url.pathname === "/v1/hub/todos/sync") result = { ok: true, synced: hubOverview.todos.length };
  else if (url.pathname.match(/^\/v1\/hub\/todos\/[^/]+\/clarify$/)) result = { ok: true, todo: hubOverview.todos[1] };
  else if (url.pathname.match(/^\/v1\/hub\/todos\/[^/]+\/dispatch$/)) result = { ok: true, taskId: "task-dispatched" };
  response.writeHead(200).end(JSON.stringify(result));
});

let fixtureHtml = "";
const web = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
  if (pathname === "/__compact") { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(fixtureHtml); return; }
  const file = path.resolve(dist, `.${pathname === "/" ? "/index.html" : pathname}`);
  if (!file.startsWith(`${dist}${path.sep}`) && file !== path.join(dist, "index.html")) { response.writeHead(403).end(); return; }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404).end(); return; }
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
  response.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(response);
});

async function listen(server) {
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  return server.address().port;
}

function captureDom(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, args, { stdio: ["ignore", "pipe", "ignore"] });
    const chunks = [];
    const timeout = setTimeout(() => child.kill(), 20000);
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timeout);
      const output = Buffer.concat(chunks).toString("utf8");
      if (code !== 0) reject(new Error(`Chromium exited ${code}; stdout: ${output.slice(-1200)}`));
      else resolve(output);
    });
  });
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ip-desktop-compact-"));
  try {
    const brokerPort = await listen(broker);
    const webPort = await listen(web);
    const appUrl = `http://127.0.0.1:${webPort}/?broker=${brokerPort}`;
    const tabs = ["settings", "tokens"];
    fixtureHtml = `<!doctype html><html><head><meta charset="utf-8"><title>pending</title><style>html,body{margin:0;padding:0;width:100vw;height:100vh;overflow:hidden}iframe{border:0;height:100vh;display:block}</style></head><body><iframe id="app" src="${appUrl}"></iframe><script>
const tabs=${JSON.stringify(tabs)}; const frame=document.getElementById("app"); const waits=(ms)=>new Promise(r=>setTimeout(r,ms));
(async()=>{await new Promise(resolve=>frame.addEventListener("load",resolve,{once:true})); await waits(1200); const doc=frame.contentDocument; const results=[];
const providerDetails=doc.getElementById("provider-local")?.closest("details");
const quotaExpandedByDefault=providerDetails?.open===true;
const expandedSettings=["settings-agents","settings-logs","settings-connections","settings-token-cards"].map(id=>doc.getElementById(id)).filter(el=>el?.tagName==="DETAILS");
const disclosures={tokens:providerDetails?[providerDetails]:[],settings:expandedSettings};
for(const width of [199,160,120]){
  frame.style.width=width+"px"; await waits(120);
  for(const tab of tabs){
    const entry=doc.getElementById("nav-"+tab);
    const hitBox=entry.getBoundingClientRect();
    const hit=doc.elementFromPoint(hitBox.left+hitBox.width/2,hitBox.top+hitBox.height/2);
    const accessibleEntry=hitBox.width>0&&hitBox.height>0&&entry.contains(hit)&&Boolean(entry.getAttribute("aria-label"));
    const titlebar=doc.querySelector(".titlebar-right");
    const gear=doc.getElementById("nav-settings");
    const gearState=titlebar?.children.length===1&&titlebar.firstElementChild===gear&&!doc.getElementById("titlebar-gpu-status")&&(tab==="settings"?gear.getClientRects().length===1&&hitBox.right>=width-12:gear.getClientRects().length===0);
    entry.click();
    for(const mode of ["collapsed","expanded"]){
      for(const details of disclosures[tab])details.open=mode==="expanded";
      await waits(40);
      const visible=[...doc.querySelectorAll("body *")].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=="hidden"); const outside=visible.filter(e=>{const r=e.getBoundingClientRect();return r.left < -1 || r.right > width+1;}).map(e=>({tag:e.tagName,cls:String(e.className||""),text:(e.innerText||"").slice(0,50),left:Math.round(e.getBoundingClientRect().left),right:Math.round(e.getBoundingClientRect().right)})); const controls=[...doc.querySelectorAll("button,input,textarea,select,a")].filter(e=>e.getClientRects().length); const clipped=controls.flatMap(e=>{const r=e.getBoundingClientRect();for(let p=e.parentElement;p&&p!==doc.body;p=p.parentElement){const ov=getComputedStyle(p).overflowX,pr=p.getBoundingClientRect();if((ov==="hidden"||ov==="clip")&&(r.left<pr.left-1||r.right>pr.right+1))return [{label:(e.innerText||e.getAttribute("aria-label")||e.value||"").slice(0,40),ancestor:String(p.className||p.tagName)}]}return []}); const buttonOverflow=controls.filter(e=>e.tagName==="BUTTON"&&e.scrollWidth>e.clientWidth+1).map(e=>({label:e.innerText,scrollWidth:e.scrollWidth,clientWidth:e.clientWidth})); const multilineButtons=controls.filter(e=>e.classList.contains("prewarm-action")).flatMap(button=>{const range=doc.createRange();range.selectNodeContents(button);const lines=[...new Set([...range.getClientRects()].map(rect=>Math.round(rect.top)))];return lines.length>1?[{label:button.innerText,lines}]:[]}); const prewarmTitle=tab==="tokens"?doc.getElementById("prewarm-gemini-5h")?.title:""; const gaugeIds=["gemini-5h","gemini-weekly","opus-5h","opus-weekly","codex-5h","codex-weekly"]; const gauges=tab==="tokens"&&mode==="expanded"?gaugeIds.map(id=>{const track=doc.getElementById("bar-"+id)?.parentElement;const ticks=track?.querySelector(".progress-ticks");return {segments:Number(ticks?.dataset.segments),trackClientWidth:track?.clientWidth,tickWidth:ticks?.getBoundingClientRect().width,fillWidth:track?.querySelector(".progress-fill")?.getBoundingClientRect().width,unavailable:doc.getElementById("label-"+id)?.textContent==="쿼터 대기 중",background:getComputedStyle(ticks).backgroundImage}}):[]; results.push({width,tab,mode,accessibleEntry,gearState,activePanels:[...doc.querySelectorAll(".view-section.active")].map(el=>el.id),navButtons:[...doc.querySelectorAll(".nav-link")].map(el=>el.dataset.section),scrollWidth:doc.documentElement.scrollWidth,clientWidth:doc.documentElement.clientWidth,outside,clipped,buttonOverflow,multilineButtons,controls:controls.length,prewarmTitle,gauges});
    }
  }
}
if(providerDetails)providerDetails.open=true;
doc.getElementById("nav-tokens")?.click(); await waits(80); const recentPanel=doc.getElementById("ai-ops-recent-results"); const recentAudit={count:doc.getElementById("ai-ops-recent-count")?.textContent||"",projects:[...doc.querySelectorAll("#ai-ops-recent-results .ai-ops-recent-project")].map(e=>e.textContent),visibleText:recentPanel?.innerText||"",detailsCount:recentPanel?.querySelectorAll("details").length||0}; const recentDetail=recentPanel?.querySelector("details"); if(recentDetail) recentDetail.open=true; doc.getElementById("token-refresh-btn")?.click(); await waits(450); const recentDetailsPreserved=Boolean(doc.getElementById("ai-ops-recent-results")?.querySelector("details")?.open);
const tokenView=doc.getElementById("view-tokens"); const providerGrid=doc.getElementById("provider-local")?.parentElement; const recentSection=tokenView?.querySelector(".ai-ops-recent-card"); const benchmark=tokenView?.querySelector(".local-metrics-card"); recentAudit.afterProviderGridBeforeBenchmark=Boolean(providerGrid?.classList.contains("token-providers-grid")&&providerGrid.contains(doc.getElementById("external-providers-host"))&&tokenView.contains(providerGrid)&&Boolean((providerGrid.closest("details") || providerGrid).compareDocumentPosition(recentSection)&4)&&recentSection?.nextElementSibling===doc.getElementById("workspace-tasks")&&Boolean(recentSection?.compareDocumentPosition(benchmark)&4));
doc.getElementById("nav-tokens")?.click(); await waits(80); doc.getElementById("filter-tasks-active")?.click(); await waits(40); const activeAuditCount=doc.querySelectorAll("#ai-ops-sessions .ai-ops-session-card").length; doc.getElementById("filter-tasks-completed")?.click(); await waits(40); const completedAuditCount=doc.querySelectorAll("#ai-ops-sessions .ai-ops-session-card").length; const aiOpsFilterCounts={active:activeAuditCount,completed:completedAuditCount,activeLabel:doc.getElementById("ai-ops-sessions-count")?.textContent||""};
doc.getElementById("nav-tokens")?.click(); await waits(80); doc.querySelector(".prewarm-mode-btn")?.click(); await waits(100); const actionButtons=[...doc.querySelectorAll("[data-prewarm-window]")]; const actionStates=actionButtons.map(button=>({model:button.dataset.prewarmWindow,windowId:button.dataset.windowId,disabled:button.disabled,title:button.title})); actionButtons.forEach(button=>button.click()); await waits(300); const legacyToast=doc.getElementById("toast")?.textContent||""; const codexCountdown=doc.getElementById("reset-codex-5h")?.textContent||"";
frame.style.width="900px"; doc.getElementById("nav-tokens")?.click(); await waits(120);
const wideLabels=[...doc.querySelectorAll(".provider-toggle,.provider-state-tag,.status-pill,.prewarm-action")].filter(e=>e.getClientRects().length).map(e=>{const range=doc.createRange();range.selectNodeContents(e);const lines=[...new Set([...range.getClientRects()].map(rect=>Math.round(rect.top)))];return {label:(e.innerText||"").trim(),overflow:e.tagName==="BUTTON"&&e.scrollWidth>e.clientWidth+1,lines};}).filter(item=>item.overflow||item.lines.length>1);
const hideBtnAlignErrors=[...doc.querySelectorAll("#view-tokens .provider-toggle, #view-tokens .section-hide-btn")].filter(e=>e.getClientRects().length).flatMap(btn=>{const container=btn.closest("[data-section-block], .provider-card");if(!container)return[];const b=btn.getBoundingClientRect(),c=container.getBoundingClientRect();return (b.right < c.right - 28 || b.top > c.top + 32)?[{label:btn.textContent?.trim(),section:container.id||container.dataset.sectionBlock,bRight:Math.round(b.right),cRight:Math.round(c.right),bTop:Math.round(b.top),cTop:Math.round(c.top)}]:[];});
const title=doc.getElementById("page-title"); const titleWordBreak=title?getComputedStyle(title).wordBreak:"";
doc.getElementById("toast")?.style.setProperty("display","none");
await fetch('http://127.0.0.1:${brokerPort}/__fixture/tokens/fail'); doc.getElementById("token-refresh-btn")?.click(); await waits(450);
const failedQuota={label:doc.getElementById("label-codex-5h")?.textContent||"",actions:[...doc.querySelectorAll("[data-prewarm-window]")].map(b=>({disabled:b.disabled,title:b.title})),gaugeTicks:doc.getElementById("bar-codex-5h")?.parentElement?.querySelector(".progress-ticks")?.dataset.segments};
await fetch('http://127.0.0.1:${brokerPort}/__fixture/tokens/recover'); doc.getElementById("token-refresh-btn")?.click(); await waits(450);
const recoveredQuota={label:doc.getElementById("label-codex-5h")?.textContent||"",disabled:doc.getElementById("prewarm-codex-5h")?.disabled};
await fetch('http://127.0.0.1:${brokerPort}/__fixture/tokens/multi-split'); doc.getElementById("token-refresh-btn")?.click(); await waits(450);
const readAccountHeaders=()=>({
  slot1Pill:doc.getElementById("antigravity-provider-pill")?.textContent||"",
  slot1EmailDisplay:doc.getElementById("antigravity-account-email")?.style.display||"",
  slot1State:doc.getElementById("antigravity-provider-state-tag")?.textContent||"",
  slot1Class:doc.getElementById("antigravity-provider-state-tag")?.className||"",
  slot2Visible:getComputedStyle(doc.getElementById("provider-antigravity-2")).display!=="none",
  slot2Pill:doc.getElementById("antigravity-2-provider-pill")?.textContent||"",
  slot2EmailDisplay:doc.getElementById("antigravity-2-account-email")?.style.display||"",
  slot2State:doc.getElementById("antigravity-2-provider-state-tag")?.textContent||"",
  slot2Class:doc.getElementById("antigravity-2-provider-state-tag")?.className||"",
  slot1WeeklyLabel:doc.getElementById("label-gemini-weekly")?.textContent||"",
  slot1ArgonHidden:doc.querySelector('#provider-antigravity [data-model-group="argon"]')?.style.display==="none",
  slot2ArgonVisible:doc.querySelector('#provider-antigravity-2 [data-model-group="argon"]')?.style.display!=="none",
  slot2OpusHidden:doc.querySelector('#provider-antigravity-2 [data-model-group="opus"]')?.style.display==="none",
});
const multiSplitHeaders=readAccountHeaders();
const multiSplitWideLabels=[...doc.querySelectorAll(".provider-toggle,.provider-state-tag,.status-pill,.prewarm-action")].filter(e=>e.getClientRects().length).map(e=>{const range=doc.createRange();range.selectNodeContents(e);const lines=[...new Set([...range.getClientRects()].map(rect=>Math.round(rect.top)))];return {label:(e.innerText||"").trim(),overflow:e.tagName==="BUTTON"&&e.scrollWidth>e.clientWidth+1,lines};}).filter(item=>item.overflow||item.lines.length>1);
const multiSplitCompact=[];
for(const width of [199,160,120]){frame.style.width=width+"px"; await waits(80); const outside=[...doc.querySelectorAll("body *")].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=="hidden").filter(e=>{const r=e.getBoundingClientRect();return r.left<-1||r.right>width+1;}).map(e=>({tag:e.tagName,cls:String(e.className||""),text:(e.innerText||"").slice(0,40),left:Math.round(e.getBoundingClientRect().left),right:Math.round(e.getBoundingClientRect().right)})); multiSplitCompact.push({width,scrollWidth:doc.documentElement.scrollWidth,clientWidth:doc.documentElement.clientWidth,outside});}
frame.style.width="900px"; await waits(80);
await fetch('http://127.0.0.1:${brokerPort}/__fixture/tokens/multi-same'); doc.getElementById("token-refresh-btn")?.click(); await waits(450);
const multiSameHeaders=readAccountHeaders();
await fetch('http://127.0.0.1:${brokerPort}/__fixture/tokens/refreshing'); doc.getElementById("token-refresh-btn")?.click(); await waits(450);
const refreshingBanner={lastUpdated:doc.getElementById("token-last-updated")?.textContent||"",codexLabel:doc.getElementById("label-codex-5h")?.textContent||""};
const viewTokensEl=doc.getElementById("view-tokens");
const tokenDetailsIsFirst=viewTokensEl?.firstElementChild?.id==="token-details";
const agyToggle=doc.querySelector('#provider-antigravity .provider-toggle[data-provider="antigravity"]');
const toggleLabel=agyToggle?.textContent?.trim()||"";
agyToggle?.click(); await waits(40);
const agyHidden=doc.getElementById("provider-antigravity")?.style.display==="none";
const restoreProviderChip=doc.querySelector('#hidden-panels-bar [data-restore-provider="antigravity"]');
const hasRestoreProviderChip=Boolean(restoreProviderChip);
restoreProviderChip?.click(); await waits(40);
const agyRestored=doc.getElementById("provider-antigravity")?.style.display!=="none";
doc.querySelector('[data-hide-section="home-actions"]')?.click(); await waits(40);
const homeActionsHidden=doc.getElementById("section-home-actions")?.style.display==="none";
const restoreSectionChip=doc.querySelector('#hidden-panels-bar [data-restore-section="home-actions"]');
const hasRestoreSectionChip=Boolean(restoreSectionChip);
restoreSectionChip?.click(); await waits(40);
const homeActionsRestored=doc.getElementById("section-home-actions")?.style.display!=="none";
doc.querySelector('#provider-antigravity .prewarm-settings-btn')?.click(); await waits(60);
const modalText=doc.getElementById("prewarm-modal-body")?.innerText||"";
const modalHasArgon=modalText.includes("Argon");
const modalHas5hAndWeekly=modalText.includes("5시간")&&modalText.includes("주간");
const weeklyOnceBtn=doc.querySelector('#prewarm-modal-body [data-prewarm-model="antigravity"][data-prewarm-window-mode="weekly"][data-prewarm-mode="once"]');
weeklyOnceBtn?.click(); await waits(80);
const weeklyOnceActive=doc.querySelector('#prewarm-modal-body [data-prewarm-model="antigravity"][data-prewarm-window-mode="weekly"][data-prewarm-mode="once"]')?.classList.contains("active")||false;
const fiveHourStillClick=doc.querySelector('#prewarm-modal-body [data-prewarm-model="antigravity"][data-prewarm-window-mode="5h"][data-prewarm-mode="click"]')?.classList.contains("active")||false;
doc.getElementById("btn-close-prewarm-modal")?.click(); await waits(40);
const layoutAndPrewarm={tokenDetailsIsFirst,toggleLabel,agyHidden,hasRestoreProviderChip,agyRestored,homeActionsHidden,hasRestoreSectionChip,homeActionsRestored,modalHasArgon,modalHas5hAndWeekly,weeklyOnceActive,fiveHourStillClick};
const scheduleBarChecks={policy:Boolean(doc.getElementById("task-schedule-policy")),provider:Boolean(doc.getElementById("task-schedule-provider")),autoApprove:Boolean(doc.getElementById("task-schedule-auto-approve")),skipAnalysis:Boolean(doc.getElementById("task-schedule-skip-analysis")),topRestartBtnInBadge:Boolean(doc.querySelector(".connection-badge #broker-restart-btn")),topRestartHiddenOnline:doc.getElementById("broker-restart-btn")?.hidden===true,settingsRestartBtn:Boolean(doc.getElementById("settings-broker-restart-btn"))};
const viewTokens=doc.getElementById("view-tokens");
const viewTokensStyle=viewTokens?getComputedStyle(viewTokens):null;
const tokenScrollbarHidden=Boolean(viewTokensStyle && viewTokensStyle.overflowX==="hidden" && viewTokensStyle.scrollbarWidth==="none");
const gridEl=doc.querySelector("#view-tokens .token-providers-grid");
const editBtnRemoved=!doc.getElementById("token-layout-edit-btn");
const resetBtn=doc.getElementById("token-layout-reset-btn");
const defaultClean=Boolean(editBtnRemoved && !gridEl?.classList.contains("has-free-layout") && !gridEl?.classList.contains("is-grid-dragging") && resetBtn?.hidden===true && gridEl?.querySelectorAll(".card-resize-handle").length>=12);
const agyCard=doc.getElementById("provider-antigravity");
const seHandle=agyCard?.querySelector(".card-resize-handle.resize-se");
const handleRect=seHandle?.getBoundingClientRect();
const beforeCol=agyCard?.style.gridColumn||"";
let noDragScrollDuringResize=false;
if(seHandle && handleRect){
  seHandle.dispatchEvent(new doc.defaultView.PointerEvent("pointerdown",{bubbles:true,button:0,clientX:handleRect.left+4,clientY:handleRect.top+4,pointerId:1}));
  doc.defaultView.dispatchEvent(new doc.defaultView.PointerEvent("pointermove",{bubbles:true,clientX:handleRect.left+160,clientY:handleRect.top+80,pointerId:1}));
  noDragScrollDuringResize=Boolean(gridEl?.classList.contains("has-free-layout") && gridEl?.classList.contains("is-grid-dragging") && gridEl.scrollWidth<=gridEl.clientWidth+1 && viewTokens && viewTokens.scrollWidth<=viewTokens.clientWidth+1);
  doc.defaultView.dispatchEvent(new doc.defaultView.PointerEvent("pointerup",{bubbles:true,clientX:handleRect.left+160,clientY:handleRect.top+80,pointerId:1}));
  await waits(60);
}
const afterCol=agyCard?.style.gridColumn||"";
const agyModels=agyCard?.querySelector(".provider-models");
const cardScrollbarHidden=Boolean(agyModels && getComputedStyle(agyModels).scrollbarWidth==="none");
const persistedAfterResize=Boolean(gridEl?.classList.contains("has-free-layout") && !gridEl?.classList.contains("is-grid-dragging") && resetBtn?.hidden===false && afterCol!==beforeCol && doc.defaultView.localStorage.getItem("ip_token_grid_layout"));
const headerEl=agyCard?.querySelector(".provider-header");
const headerRect=headerEl?.getBoundingClientRect();
const beforeDragCol=agyCard?.style.gridColumn||"";
const beforeDragRow=agyCard?.style.gridRow||"";
let noDragScrollDuringMove=false;
if(headerEl && headerRect){
  headerEl.dispatchEvent(new doc.defaultView.PointerEvent("pointerdown",{bubbles:true,button:0,clientX:headerRect.left+12,clientY:headerRect.top+12,pointerId:2}));
  doc.defaultView.dispatchEvent(new doc.defaultView.PointerEvent("pointermove",{bubbles:true,clientX:headerRect.left+160,clientY:headerRect.top+60,pointerId:2}));
  noDragScrollDuringMove=Boolean(gridEl?.classList.contains("has-free-layout") && gridEl?.classList.contains("is-grid-dragging") && gridEl.scrollWidth<=gridEl.clientWidth+1 && viewTokens && viewTokens.scrollWidth<=viewTokens.clientWidth+1);
  doc.defaultView.dispatchEvent(new doc.defaultView.PointerEvent("pointerup",{bubbles:true,clientX:headerRect.left+160,clientY:headerRect.top+60,pointerId:2}));
  await waits(60);
}
const afterDragCol=agyCard?.style.gridColumn||"";
const afterDragRow=agyCard?.style.gridRow||"";
const movedDirectly=Boolean((afterDragCol!==beforeDragCol || afterDragRow!==beforeDragRow) && !gridEl?.classList.contains("is-grid-dragging"));
resetBtn?.click(); await waits(40);
const resetCleared=Boolean(!gridEl?.classList.contains("has-free-layout") && !gridEl?.classList.contains("is-grid-dragging") && resetBtn?.hidden===true && !doc.defaultView.localStorage.getItem("ip_token_grid_layout") && !agyCard?.style.gridColumn);
const freeGridChecks={tokenScrollbarHidden,defaultClean,noDragScrollDuringResize,cardScrollbarHidden,beforeCol,afterCol,persistedAfterResize,noDragScrollDuringMove,movedDirectly,resetCleared};
document.title=JSON.stringify({results,quotaExpandedByDefault,legacyToast,actionStates,codexCountdown,wideLabels,hideBtnAlignErrors,titleWordBreak,failedQuota,recoveredQuota,multiSplitHeaders,multiSplitWideLabels,multiSplitCompact,multiSameHeaders,refreshingBanner,recentAudit,recentDetailsPreserved,aiOpsFilterCounts,layoutAndPrewarm,scheduleBarChecks,freeGridChecks});})();</script></body></html>`;
    const launcher = [
      "--headless=new", "--no-sandbox", "--disable-gpu", "--allow-file-access-from-files", "--no-first-run",
      "--disable-default-apps", "--disable-background-networking", "--password-store=basic", "--window-size=900,1000", "--virtual-time-budget=8000", "--run-all-compositor-stages-before-draw", "--dump-dom", `--user-data-dir=${temp}`,
      `http://127.0.0.1:${webPort}/__compact`,
    ];
    if (process.env.IP_PARITY_SCREENSHOT_PATH) {
      fs.mkdirSync(path.dirname(process.env.IP_PARITY_SCREENSHOT_PATH), { recursive: true });
      launcher.splice(launcher.length - 1, 0, `--screenshot=${process.env.IP_PARITY_SCREENSHOT_PATH}`);
    }
    const dom = await captureDom(launcher);
    const raw = dom.match(/<title>(.*?)<\/title>/s)?.[1];
    assert(raw, "Chromium returned no desktop layout report.");
    const { results: report, quotaExpandedByDefault, legacyToast, actionStates, codexCountdown, wideLabels, hideBtnAlignErrors, titleWordBreak, failedQuota, recoveredQuota, multiSplitHeaders, multiSplitWideLabels, multiSplitCompact, multiSameHeaders, refreshingBanner, recentAudit, recentDetailsPreserved, aiOpsFilterCounts, layoutAndPrewarm, scheduleBarChecks, freeGridChecks } = JSON.parse(raw.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    assert.equal(report.length, 12, "both primary tabs must be measured closed and expanded at all three widths");
    assert.equal(quotaExpandedByDefault, true, "provider quota details must be expanded when the combined screen first loads");
    for (const item of report) {
      assert.equal(item.gearState, true, "the only titlebar control must be an accessible right-aligned Settings gear on Tokens");
      assert.deepEqual([...item.navButtons].sort(), tabs, "only the gear and return controls may be present");
      assert.equal(item.accessibleEntry, true, "the active screen navigation button must have a name and receive a pointer at compact widths");
      assert.deepEqual(item.activePanels, [`view-${item.tab}`], "clicking a primary tab must activate exactly its panel");
      assert(item.scrollWidth <= item.clientWidth, `horizontal page overflow: ${JSON.stringify(item)}`);
      assert.equal(item.outside.length, 0, `visible leaf/control bounds exceed ${item.width}px on ${item.tab}: ${JSON.stringify(item.outside)}`);
      assert.equal(item.clipped.length, 0, `control is clipped at ${item.width}px on ${item.tab}: ${JSON.stringify(item.clipped)}`);
      assert.equal(item.buttonOverflow.length, 0, `button text overflows at ${item.width}px on ${item.tab}: ${JSON.stringify(item.buttonOverflow)}`);
      assert.equal(item.multilineButtons.length, 0, `button label wraps at ${item.width}px on ${item.tab}: ${JSON.stringify(item.multilineButtons)}`);
    }
    assert.equal(recentAudit.afterProviderGridBeforeBenchmark, true, "recent audit results follow the complete provider grid and precede local benchmarks");
    assert.equal(recentAudit.count, "검토 결과 3건", "recent audit panel is limited to the latest three reviewed sessions");
    assert.deepEqual(recentAudit.projects, ["Project Delta", "Project Gamma", "Project Beta"], "latest reviewed items sort by review date and omit older sessions");
    assert.equal(recentAudit.detailsCount, 3, "recent result cards expose native details disclosure");
    for (const verdict of ["문제 발견", "참고 사항 기록", "특이 사항 없음"]) {
      assert(recentAudit.visibleText.includes(verdict), `recent results show the expected verdict: ${verdict}`);
    }
    assert(!recentAudit.visibleText.includes("internal-audit-") && !recentAudit.visibleText.includes("Old Project"), "recent cards omit raw IDs and sessions outside the latest three");
    assert.equal(recentDetailsPreserved, true, "open recent review details remain open after an unchanged poll");
    assert.equal(aiOpsFilterCounts.active, 1, "only not-yet-reviewed AI Ops sessions appear in the active filter");
    assert.equal(aiOpsFilterCounts.completed, 4, "only reviewed AI Ops sessions appear in completed history");
    assert.equal(aiOpsFilterCounts.activeLabel, "감리 완료 4건", "AI Ops count follows the selected completed filter");
    for (const item of report.filter((entry) => entry.tab === "tokens" && entry.mode === "expanded")) {
      assert(item.prewarmTitle.includes("요청합니다") && item.prewarmTitle.includes("확인되지 않습니다"), `prewarm tooltip must describe dispatch without promising timer confirmation: ${item.prewarmTitle}`);
      assert(!item.prewarmTitle.includes("보존"), `prewarm tooltip must not promise a quota preservation percentage: ${item.prewarmTitle}`);
      assert.equal(item.gauges.length, 6, "desktop must render all six quota gauges");
      for (const [index, gauge] of item.gauges.entries()) {
        const segments = index % 2 === 1 ? 7 : 5;
        assert.equal(gauge.segments, segments, `desktop gauge ${index} must have ${segments} segments`);
        assert(Math.abs(gauge.trackClientWidth - gauge.tickWidth) < 1, `desktop gauge ${index} ticks must cover the full track: ${JSON.stringify(gauge)}`);
        assert(gauge.background.includes("linear-gradient") && (gauge.background.match(/rgba\(255, 255, 255, 0\.55\)/g) || []).length === (segments - 1) * 2, `desktop gauge ${index} computed gradient must retain the shared ${segments}-segment positions`);
      }
    }
    assert.equal(actionStates.length, 7, `desktop must render separate 5h and weekly trigger buttons for canonical models: ${JSON.stringify(actionStates)}`);
    assert.deepEqual(actionStates.map((button) => button.windowId).sort(), ["argon-weekly", "codex-5h", "codex-weekly", "gemini-5h", "gemini-weekly", "opus-5h", "opus-weekly"]);
    assert.deepEqual(actionStates.map((button) => button.model).sort(), ["antigravity", "antigravity", "argon", "codex", "codex", "opus", "opus"]);
    assert(actionStates.every((button) => !button.disabled && button.title.includes("확인되지 않습니다")), `Ready model action buttons must be enabled with truthful titles: ${JSON.stringify(actionStates)}`);
    assert.deepEqual(prewarmRequests.map((request) => `${request.model}:${request.window || "5h"}`).sort(), ["antigravity:5h", "antigravity:weekly", "argon:weekly", "codex:5h", "codex:weekly", "opus:5h", "opus:weekly"], "mode selection must not trigger prewarm; each 5h and weekly action button must call its model+window through the fake broker");
    assert(codexCountdown.includes("Ready") || codexCountdown.includes("Refreshes in"), `ChatGPT 5h countdown/status element must be restored: ${codexCountdown}`);
    assert.equal(wideLabels.length, 0, `provider controls and status labels must remain single-line at the normal 900px desktop viewport: ${JSON.stringify(wideLabels)}`);
    assert.equal(hideBtnAlignErrors.length, 0, `all 숨기기 buttons must align to the top-right of their card/section: ${JSON.stringify(hideBtnAlignErrors)}`);
    assert.equal(titleWordBreak, "keep-all", "Korean token heading must wrap between words, not split Korean words");
    assert(legacyToast.includes("구형 브로커가 요청을 접수했습니다") && legacyToast.includes("확인되지 않습니다"), `legacy prewarm response must be acknowledged without claiming execution: ${legacyToast}`);
    assert(!failedQuota.label.includes("100%") && !failedQuota.label.includes("100.00%"), `quota HTTP 500 must not retain a fresh-looking prior percentage: ${JSON.stringify(failedQuota)}`);
    assert(failedQuota.actions.every((button) => button.disabled), `quota HTTP 500 must disable prewarm actions: ${JSON.stringify(failedQuota)}`);
    assert.equal(failedQuota.gaugeTicks, "5", "unavailable quota must retain its gauge track and ticks");
    assert.match(recoveredQuota.label, /\b0(?:\.0+)?%/, `a fresh exhausted value must recover as actual 0%: ${JSON.stringify(recoveredQuota)}`);
    assert.equal(recoveredQuota.disabled, true, "fresh exhausted quota must not allow prewarm");
    assert.equal(multiSplitHeaders.slot1Pill, "ide@example.com", `slot 1 banner must show active IDE account email: ${JSON.stringify(multiSplitHeaders)}`);
    assert.equal(multiSplitHeaders.slot1EmailDisplay, "none", "duplicate account-email-tag must stay hidden in slot 1");
    assert.equal(multiSplitHeaders.slot1State, "Active IDE", `slot 1 state tag must show Active IDE: ${JSON.stringify(multiSplitHeaders)}`);
    assert(multiSplitHeaders.slot1Class.includes("active-ide"), `slot 1 state tag must include active-ide class: ${JSON.stringify(multiSplitHeaders)}`);
    assert.equal(multiSplitHeaders.slot2Visible, true, "slot 2 card must be visible when two distinct accounts exist");
    assert.equal(multiSplitHeaders.slot2Pill, "agy2@example.com", `slot 2 banner must show active 2.0 account email: ${JSON.stringify(multiSplitHeaders)}`);
    assert.equal(multiSplitHeaders.slot2EmailDisplay, "none", "duplicate account-email-tag must stay hidden in slot 2");
    assert.equal(multiSplitHeaders.slot2State, "Active 2.0", `slot 2 state tag must show Active 2.0: ${JSON.stringify(multiSplitHeaders)}`);
    assert(multiSplitHeaders.slot2Class.includes("active-agy2"), `slot 2 state tag must include active-agy2 class: ${JSON.stringify(multiSplitHeaders)}`);
    assert.equal(multiSplitHeaders.slot1WeeklyLabel, "99.99% remaining", `99.99833% must format as 99.99% remaining, never 100.00%: ${JSON.stringify(multiSplitHeaders)}`);
    assert.equal(multiSplitHeaders.slot1ArgonHidden, true, `unreported Argon block must be hidden on slot 1: ${JSON.stringify(multiSplitHeaders)}`);
    assert.equal(multiSplitHeaders.slot2ArgonVisible, true, `reported Argon block must stay visible on slot 2: ${JSON.stringify(multiSplitHeaders)}`);
    assert.equal(multiSplitHeaders.slot2OpusHidden, true, `unreported Claude block must be hidden on slot 2: ${JSON.stringify(multiSplitHeaders)}`);
    assert.equal(multiSplitWideLabels.length, 0, `multi-account provider badges must stay single-line at 900px: ${JSON.stringify(multiSplitWideLabels)}`);
    for (const item of multiSplitCompact) {
      assert(item.scrollWidth <= item.clientWidth, `multi-account horizontal overflow at ${item.width}px: ${JSON.stringify(item)}`);
      assert.equal(item.outside.length, 0, `multi-account elements exceed ${item.width}px: ${JSON.stringify(item.outside)}`);
    }
    assert.equal(multiSameHeaders.slot1Pill, "both@example.com", `dual-active slot 1 banner must show account email: ${JSON.stringify(multiSameHeaders)}`);
    assert.equal(multiSameHeaders.slot1State, "Active IDE · 2.0", `dual-active account must display Active IDE · 2.0: ${JSON.stringify(multiSameHeaders)}`);
    assert(multiSameHeaders.slot1Class.includes("active-both"), `dual-active state tag must include active-both class: ${JSON.stringify(multiSameHeaders)}`);
    assert.equal(multiSameHeaders.slot2Pill, "idle@example.com", `inactive saved account must fill slot 2: ${JSON.stringify(multiSameHeaders)}`);
    assert.equal(multiSameHeaders.slot2State, "연결됨", `inactive saved account must display 연결됨: ${JSON.stringify(multiSameHeaders)}`);
    assert(!multiSameHeaders.slot2Class.includes("online"), `inactive saved account must not be marked online: ${JSON.stringify(multiSameHeaders)}`);
    assert(refreshingBanner.lastUpdated.includes("갱신 중"), `SWR refreshing response must display 갱신 중 status: ${JSON.stringify(refreshingBanner)}`);
    assert(refreshingBanner.codexLabel.includes("100"), `SWR refreshing response must keep token percentages visible: ${JSON.stringify(refreshingBanner)}`);
    assert.equal(layoutAndPrewarm.tokenDetailsIsFirst, true, "쿼터 상세 보기 (#token-details) must be the first child of #view-tokens");
    assert.equal(layoutAndPrewarm.toggleLabel, "숨기기", "provider card toggle button must read 숨기기");
    assert.equal(layoutAndPrewarm.agyHidden, true, "clicking 숨기기 must hide the provider card");
    assert.equal(layoutAndPrewarm.hasRestoreProviderChip, true, "hiding a provider card must render a restore chip in #hidden-panels-bar");
    assert.equal(layoutAndPrewarm.agyRestored, true, "clicking the restore chip must restore the provider card");
    assert.equal(layoutAndPrewarm.homeActionsHidden, true, "clicking section hide button must hide the section");
    assert.equal(layoutAndPrewarm.hasRestoreSectionChip, true, "hiding a section must render a restore chip in #hidden-panels-bar");
    assert.equal(layoutAndPrewarm.homeActionsRestored, true, "clicking the section restore chip must restore the section");
    assert.equal(layoutAndPrewarm.modalHasArgon, false, "prewarm settings modal must not include Argon 4");
    assert.equal(layoutAndPrewarm.modalHas5hAndWeekly, true, "prewarm settings modal must show separate 5시간 and 주간 controls");
    assert.equal(layoutAndPrewarm.weeklyOnceActive, true, "clicking weekly Once must activate weekly Once");
    assert.equal(layoutAndPrewarm.fiveHourStillClick, true, "changing weekly prewarm mode must keep 5h mode independent");
    assert.deepStrictEqual(scheduleBarChecks, { policy: true, provider: true, autoApprove: true, skipAnalysis: true, topRestartBtnInBadge: true, topRestartHiddenOnline: true, settingsRestartBtn: true }, "task schedule bar and broker restart controls must all be present and hidden when online");
    assert.equal(freeGridChecks.tokenScrollbarHidden, true, "#view-tokens must suppress horizontal overflow and visible scrollbars");
    assert.equal(freeGridChecks.defaultClean, true, "free-grid token canvas must have no edit button, no active drag state, hidden reset button, and always-ready resize handles");
    assert.equal(freeGridChecks.noDragScrollDuringResize, true, "resizing a token card must enable free-grid immediately and keep zero horizontal scroll overflow");
    assert.equal(freeGridChecks.cardScrollbarHidden, true, "resized token card .provider-models must hide scrollbars");
    assert.equal(freeGridChecks.persistedAfterResize, true, "direct resizing a token card must persist ip_token_grid_layout and reveal reset button");
    assert.equal(freeGridChecks.noDragScrollDuringMove, true, "dragging a token card header must keep zero horizontal scroll overflow");
    assert.equal(freeGridChecks.movedDirectly, true, "direct dragging a token card header must move card on grid without an edit mode toggle");
    assert.equal(freeGridChecks.resetCleared, true, "clicking 배치 초기화 must clear custom grid layout and storage");
    console.log(JSON.stringify({ checks: report.length, widths: [199, 160, 120], tabs, violations: 0 }));
  } finally {
    await Promise.all([new Promise((resolve) => broker.close(resolve)), new Promise((resolve) => web.close(resolve))]);
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
