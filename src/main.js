import "./style.css";
import {
  capacityTone,
  mergeQuotaSettings,
  clampPollInterval,
  buildTokenMetric,
  absoluteTokenText,
  formatQuotaPercentage,
  isResetCountdownActive,
  buildGaugeTickGradient,
  calculateCapacitySummary,
  localServerBadge,
  localLoadedModelLabel,
  validateExternalProvider,
  parseExternalPayload,
  parseModelList,
  modelDiscoveryUrls,
  EXTERNAL_POLL_MIN_MS,
  detectRefilledQuotaWindows,
  ANTIGRAVITY_STOP_SELECTORS,
  PREWARM_TARGETS,
  canTriggerPrewarm,
} from "@shared/quota";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { classifyCollectionResponse } from "./api-read-state.mjs";
import {
  renderEcosystemMatrixHtml,
  renderHubTodoListHtml,
  renderPlaybooksHtml,
} from "@shared/hub";

// Broker base URL. 37241 is the canonical standalone port; during vite dev a
// separate broker on another port can be attached with ?broker=<port> (dev-only
// convenience — the Tauri shell always launches 37241 via broker-server.js).
// BROKER_PORT is the single source of truth for every user-facing label.
const _BROKER_PORT = Number(new URLSearchParams(location.search).get("broker"));
const BROKER_PORT = (Number.isFinite(_BROKER_PORT) && _BROKER_PORT > 0) ? _BROKER_PORT : 37241;
const API = "http://127.0.0.1:" + BROKER_PORT;
// Reflect the actual broker port in the footer (canonical 37241, or the
// ?broker= override in dev) so the label never lies about which process is up.
{
  const _footer = document.getElementById("broker-footer");
  if (_footer) _footer.textContent = `v0.17.1 · loopback ${BROKER_PORT}`;
  // Every endpoint label in the settings tab reflects the actual broker port
  // (BROKER_PORT), so dev ?broker=<port> runs never show a stale 37241 URL.
  const _setEndpoint = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  _setEndpoint("settings-bind-url", API);
  _setEndpoint("settings-status-url", `${API}/v1/tokens/status`);
  _setEndpoint("settings-mcp-url", `${API}/mcp`);
  _setEndpoint("settings-chatgpt-mcp-url", `${API}/mcp`);
  _setEndpoint("settings-agent-card-url", `${API}/.well-known/agent-card.json`);
  const _claudeCmd = document.getElementById("settings-claude-cli-cmd");
  if (_claudeCmd) _claudeCmd.textContent = `claude mcp add integrated-power ${API}/mcp`;
  // The home stat placeholder reflects the brand count — set by the
  // post-declaration block below (AGENT_BRANDS is not in scope here yet).
  const _statBroker = document.getElementById("stat-broker");
  if (_statBroker) _statBroker.textContent = `가동중 (${BROKER_PORT})`;
}
const streams = new Map();

// Shared quota settings schema: defaults + coercion live in shared/quota.
// Persistence stays local (localStorage) — only the schema is shared.
const quotaSettings = mergeQuotaSettings({
  pollIntervalMs: localStorage.getItem("ip_poll_interval") ? Number(localStorage.getItem("ip_poll_interval")) : undefined,
  notifyOnFull: localStorage.getItem("ip_notify_full_tokens") !== "false",
  prewarmModes: {
    antigravity: localStorage.getItem("ip_prewarm_mode_antigravity") || localStorage.getItem("ip_prewarm_mode"),
    opus: localStorage.getItem("ip_prewarm_mode_opus") || localStorage.getItem("ip_prewarm_mode"),
    codex: localStorage.getItem("ip_prewarm_mode_codex") || localStorage.getItem("ip_prewarm_mode"),
  },
  weeklyPrewarmModes: {
    antigravity: localStorage.getItem("ip_prewarm_weekly_mode_antigravity") || "click",
    opus: localStorage.getItem("ip_prewarm_weekly_mode_opus") || "click",
    codex: localStorage.getItem("ip_prewarm_weekly_mode_codex") || "click",
  },
});

const prefixOf = {
  "gemini-5h": "antigravity", "gemini-weekly": "antigravityWeekly",
  "argon-5h": "argon", "argon-weekly": "argonWeekly",
  "opus-5h": "opus", "opus-weekly": "opusWeekly",
  "codex-5h": "codex", "codex-weekly": "codexWeekly",
  "antigravity": "antigravity", "argon": "argon", "opus": "opus", "codex": "codex",
};
const prewarmModelByWindow = {
  "gemini-5h": "antigravity",
  "gemini-weekly": "antigravity",
  "argon-5h": "argon",
  "argon-weekly": "argon",
  "opus-5h": "opus",
  "opus-weekly": "opus",
  "codex-5h": "codex",
  "codex-weekly": "codex",
};
let providerDndController = null;

const TOKEN_GRID_STORAGE_KEY = "ip_token_grid_layout";
const TOKEN_GRID_COLS = 12;
const TOKEN_GRID_ROW_HEIGHT = 24;
const TOKEN_GRID_GAP = 10;
const TOKEN_GRID_MIN_COL_SPAN = 2;
const TOKEN_GRID_MAX_COL_SPAN = 12;
const TOKEN_GRID_MIN_ROW_SPAN = 4;
const TOKEN_GRID_MAX_ROW_SPAN = 40;

function loadTokenGridLayout() {
  try {
    const raw = localStorage.getItem(TOKEN_GRID_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

function saveTokenGridLayout(layout) {
  try {
    if (!layout || Object.keys(layout).length === 0) {
      localStorage.removeItem(TOKEN_GRID_STORAGE_KEY);
    } else {
      localStorage.setItem(TOKEN_GRID_STORAGE_KEY, JSON.stringify(layout));
    }
  } catch {
    /* ignore storage errors */
  }
}

const state = {
  capabilities: [],
  tasks: [],
  approvals: [],
  aiOpsSessions: [],
  aiOpsError: "",
  aiOpsRecentSessions: [],
  aiOpsRecentError: "",
  tokenStatus: null,
  previousTokenStatus: null,
  lastFullNotified: false,
  notifyOnFullTokens: quotaSettings.notifyOnFull,
  pollInterval: quotaSettings.pollIntervalMs,
  autoStartEnabled: false,
  logs: { path: "", lines: [] },
  recentEvents: [],
  lastLoggedHiddenGroupsKey: "",
  mainProvider: "google.antigravity.ide",
  brokerOnline: false,
  lastSyncAt: null,
  tokenGridLayout: loadTokenGridLayout(),
  tokenStatusError: "",
  tokenStatusRefreshing: false,
  activeTab: "tokens", // DEFAULT ACTIVE TAB
  taskFilter: "active", // AI Ops reviewed vs all other statuses; task completed vs non-terminal records.
  activeClarificationTodoId: null,
  // External (user-registered) providers: { id, name, baseUrl, quotaUrl?, apiKey?, defaultModel?, discoverModels, pollMs, enabled }[]
  externalProviders: [],
  // Latest parsed quota result per provider id (from the broker-side fetch).
  externalData: {},
  // Latest discovered model list per provider id (OpenAI /v1/models or Ollama /api/tags).
  externalModels: {},
  workspaceId: localStorage.getItem("ip_workspace_id") || "",
  workspacePath: localStorage.getItem("ip_workspace_path") || "",
  workspaces: [],
  quotaSettingsRevision: 0,
  quotaSettingsInitialized: false,
  quotaSettings: {
    ...quotaSettings,
    prewarmModes: { ...quotaSettings.prewarmModes },
    weeklyPrewarmModes: { ...quotaSettings.weeklyPrewarmModes },
    accountPrewarmModes: { ...(quotaSettings.accountPrewarmModes || {}) },
    accountWeeklyPrewarmModes: { ...(quotaSettings.accountWeeklyPrewarmModes || {}) },
    notifications: { ...quotaSettings.notifications },
  },
  brokerHealth: null,
  hubOverview: null,
  hubEcosystem: null,
  hubTodos: [],
  hubPlaybooks: [],
  hubConfig: null,
  hubError: null,
  lastManualPrewarmAt: 0,
  seenPrewarmNotificationIds: new Set(),
  activePrewarmAccount: "",
};

const defaults = [
  { provider: "google.antigravity.ide", label: "Antigravity IDE / Agy", mode: "cli", capabilities: ["leader", "executor"], available: false, stateKind: "not_installed", stateLabel: "설치X", reason: "확인중" },
  { provider: "local.openai-compatible", label: "로컬 Qwen 3.8 27B", mode: "local", capabilities: ["executor", "local-mcp"], available: false, stateKind: "not_installed", stateLabel: "설치X", model: "qwen3.8:27b", reason: "확인중" },
  { provider: "openai.codex.app", label: "Codex App Server", mode: "app-server", capabilities: ["leader", "executor"], available: false, stateKind: "not_installed", stateLabel: "설치X", reason: "확인중" },
  { provider: "openai.chatgpt.app", label: "ChatGPT desktop/web MCP app", mode: "gui", capabilities: ["leader", "remote-mcp"], available: false, stateKind: "not_installed", stateLabel: "설치X", reason: "확인중" },
  { provider: "anthropic.claude.desktop", label: "Claude Desktop local MCP", mode: "gui", capabilities: ["leader", "local-mcp"], available: false, stateKind: "not_installed", stateLabel: "설치X", reason: "확인중" },
  { provider: "google.antigravity.app", label: "Antigravity", mode: "gui", capabilities: ["leader", "executor"], available: false, stateKind: "not_installed", stateLabel: "설치X", reason: "확인중" },
  { provider: "anthropic.cowork", label: "Claude Cowork", mode: "gui", capabilities: ["leader"], available: false, stateKind: "not_installed", stateLabel: "설치X", reason: "미지원" },
  { provider: "xai.grok", label: "xAI Grok", mode: "gui", capabilities: ["leader"], available: false, stateKind: "not_installed", stateLabel: "설치X", reason: "미지원" },
];

const $ = (id) => document.getElementById(id);
// Brand grouping: several broker capabilities are different INSTALL SURFACES
// of one product/account
const AGENT_BRANDS = {
  "openai.codex.app": "chatgpt",
  "openai.chatgpt.app": "chatgpt",
  "anthropic.claude.desktop": "claude",
  "anthropic.cowork": "claude",
  "google.antigravity.ide": "antigravity",
  "google.antigravity.app": "antigravity",
  "local.openai-compatible": "local",
  "xai.grok": "grok",
};
const AGENT_BRAND_LABELS = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  antigravity: "Antigravity",
  local: "로컬 Qwen 3.8 27B",
  grok: "Grok",
};
// Home stat denominator: brand groups (5), not raw install surfaces (8).
{
  const _statAgents = document.getElementById("stat-agents");
  if (_statAgents) _statAgents.textContent = `- / 5개`;
}
function brandGroups() {
  const groups = new Map();
  for (const item of currentCapabilities()) {
    const key = AGENT_BRANDS[item.provider] || item.provider;
    if (!groups.has(key)) {
      groups.set(key, { key, label: AGENT_BRAND_LABELS[key] || item.label || item.provider, items: [] });
    }
    groups.get(key).items.push(item);
  }
  return Array.from(groups.values());
}
// Representative surface of a brand for the main-agent selection: the first
// installed surface, else the first one.
const brandRepresentative = (g) => g.items.find((i) => i.available) || g.items[0];
const node = (tag, text, className) => {
  const value = document.createElement(tag);
  if (text !== undefined) value.textContent = String(text);
  if (className) value.className = className;
  return value;
};
const button = (text, className, data = {}) => {
  const value = node("button", text, className);
  Object.assign(value.dataset, data);
  return value;
};
const safeText = (value, fallback = "-") => (value === undefined || value === null || value === "" ? fallback : String(value));

// Apple Liquid Glass Theme System (titanium, pearl, cashmere)
function applyTheme(themeName) {
  const chosen = ["titanium", "pearl", "cashmere"].includes(themeName) ? themeName : "titanium";
  document.documentElement.setAttribute("data-theme", chosen);
  const shell = $("app-shell");
  if (shell) shell.setAttribute("data-theme", chosen);
  localStorage.setItem("ipcc.liquidTheme", chosen);

  ["titanium", "pearl", "cashmere"].forEach((t) => {
    const btn = $(`theme-btn-${t}`);
    if (btn) btn.classList.toggle("active", t === chosen);
  });

  const footerTheme = $("footer-version-theme");
  if (footerTheme) {
    const themeLabels = {
      titanium: "Integrated Power v0.17.1 · Smoked Titanium Liquid Glass",
      pearl: "Integrated Power v0.17.1 · Pearl White Liquid Glass",
      cashmere: "Integrated Power v0.17.1 · Warm Cashmere Stone",
    };
    footerTheme.textContent = themeLabels[chosen] || themeLabels.titanium;
  }
}

async function api(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout ?? 10000);
  try {
    const response = await fetch(`${API}${path}`, {
      ...options,
      signal: controller.signal,
      headers: { "content-type": "application/json", ...(options.headers || {}) },
    });
    const text = await response.text();
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
    if (!response.ok) {
      const err = new Error(body.error || (Array.isArray(body.errors) ? body.errors.map((item) => typeof item === "string" ? item : item?.message || item?.error || item?.code).filter(Boolean).join(" · ") : "") || `HTTP ${response.status}`);
      err.status = response.status;
      err.body = body;
      throw err;
    }
    return body;
  } finally { clearTimeout(timer); }
}

function workspaceReadUrl(endpoint) {
  const query = new URLSearchParams();
  if (state.workspacePath.trim()) query.set("workspacePath", state.workspacePath.trim());
  else if (state.workspaceId) query.set("workspaceId", state.workspaceId);
  else return undefined;
  return `${endpoint}?${query}`;
}

function workspaceSelectionValue() {
  return state.workspacePath ? `path:${state.workspacePath}` : state.workspaceId ? `id:${state.workspaceId}` : "";
}

function renderWorkspaceChoices() {
  const select = $("workspace-context-select");
  if (!select) return;
  const selected = workspaceSelectionValue();
  select.replaceChildren();
  select.append(new Option("워크스페이스 선택", ""));
  for (const workspace of state.workspaces) {
    if (workspace?.workspaceId) select.append(new Option(workspace.workspaceId, `id:${workspace.workspaceId}`));
  }
  const paths = [...new Set(state.tasks.map((task) => task.workspacePath).filter((value) => typeof value === "string" && value.trim()))];
  for (const workspacePath of paths) select.append(new Option(workspacePath, `path:${workspacePath}`));
  select.value = selected;
  const pathInput = $("workspace-context-path");
  if (pathInput && pathInput.value !== state.workspacePath) pathInput.value = state.workspacePath;
}

function setWorkspaceContext(value, pathValue = "") {
  state.workspaceId = value.startsWith("id:") ? value.slice(3) : "";
  state.workspacePath = pathValue.trim() || (value.startsWith("path:") ? value.slice(5) : "");
  localStorage.setItem("ip_workspace_id", state.workspaceId);
  localStorage.setItem("ip_workspace_path", state.workspacePath);
  renderWorkspaceChoices();
  void refresh();
}

function updateWorkspaceContextFromControls() {
  const selectValue = $("workspace-context-select")?.value || "";
  const pathValue = $("workspace-context-path")?.value || "";
  setWorkspaceContext(selectValue, pathValue);
}

function applyQuotaSettingsEnvelope(envelope) {
  if (!envelope || envelope.ok === false || !envelope.settings) return false;
  state.quotaSettingsRevision = Number(envelope.revision) || 0;
  state.quotaSettingsInitialized = Boolean(envelope.initialized);
  if (!state.quotaSettingsInitialized) return true;
  state.quotaSettings = mergeQuotaSettings(envelope.settings);
  state.pollInterval = state.quotaSettings.pollIntervalMs;
  state.notifyOnFullTokens = state.quotaSettings.notifyOnFull;
  for (const [prefix, mode] of Object.entries(state.quotaSettings.prewarmModes)) localStorage.setItem(`ip_prewarm_mode_${prefix}`, mode);
  for (const [prefix, mode] of Object.entries(state.quotaSettings.weeklyPrewarmModes || {})) localStorage.setItem(`ip_prewarm_weekly_mode_${prefix}`, mode);
  localStorage.setItem("ip_poll_interval", String(state.pollInterval));
  localStorage.setItem("ip_notify_full_tokens", String(state.notifyOnFullTokens));
  if ($("setting-poll-interval-select")) $("setting-poll-interval-select").value = String(state.pollInterval);
  if ($("setting-token-notify-toggle")) $("setting-token-notify-toggle").checked = state.notifyOnFullTokens;
  if (pollTimer && pollTimerInterval !== state.pollInterval) {
    clearInterval(pollTimer);
    pollTimerInterval = state.pollInterval;
    pollTimer = setInterval(refresh, state.pollInterval);
  }
  renderPrewarmToolbar();
  return true;
}

async function saveQuotaSettings({ message } = {}) {
  const initializeFrom = state.quotaSettingsInitialized ? undefined : "desktop";
  try {
    const saved = await api("/v1/settings/quota", {
      method: "POST",
      body: JSON.stringify({
        settings: state.quotaSettings,
        expectedRevision: state.quotaSettingsRevision,
        idempotencyKey: crypto.randomUUID(),
        ...(initializeFrom ? { initializeFrom } : {}),
      }),
    });
    applyQuotaSettingsEnvelope(saved);
    if (message) showToast(message);
    return true;
  } catch (error) {
    if (error.status === 409 && error.body?.settings) {
      applyQuotaSettingsEnvelope(error.body);
      showToast("설정이 다른 화면에서 바뀌었습니다. 최신 서버 설정을 적용했습니다.", true);
    } else {
      showToast(`통합 설정 저장 실패: ${error.message}`, true);
    }
    return false;
  }
}

let brokerStale = false;
const isStaleBrokerError = (e) =>
  e && e.status === 404 && /not_found/.test(e.message || "");
const STALE_BROKER_HINT = "브로커를 재시작하세요 (IDE 브로커: Antigravity 재시작 · dev 브로커: npm run dev 재실행)";

function setConnection(kind, message) {
  state.brokerOnline = kind === "online";
  const isOffline = kind === "offline";
  const badge = $("connection-badge");
  if (badge) badge.classList.toggle("is-offline", isOffline);
  const dot = $("connection-dot");
  if (dot) dot.className = `connection-dot ${kind === "online" ? "online" : "offline"}`;
  const label = $("connection-label");
  if (label) label.textContent = message;
  const restartBtn = $("broker-restart-btn");
  if (restartBtn) restartBtn.hidden = !isOffline;
  const statBroker = $("stat-broker");
  const isStale = Boolean(kind === "online" && state.brokerHealth?.staleBuild);
  if (statBroker) {
    statBroker.textContent = kind === "online"
      ? (isStale ? `가동중 (${BROKER_PORT} · 새 빌드 감지 — 재시작 권장)` : `가동중 (${BROKER_PORT})`)
      : "연결 끊김";
  }
  const settingsRestartBtn = $("settings-broker-restart-btn");
  if (settingsRestartBtn) settingsRestartBtn.classList.toggle("is-stale", isStale);
}

function currentCapabilities() {
  const values = state.capabilities.length ? state.capabilities : defaults;
  return defaults.map((fallback) => values.find((item) => item.provider === fallback.provider) || fallback)
    .concat(values.filter((item) => !defaults.some((fallback) => fallback.provider === item.provider)));
}

let toastTimer;
function showToast(message, isError = false) {
  const toast = $("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.style.borderColor = isError ? "var(--accent-rose)" : "var(--accent-amber)";
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 3800);
}

async function copyToClipboard(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch (error) {
    showToast("클립보드 복사 실패: " + error.message, true);
  }
}

function requestNotificationPermission() {
  if ("Notification" in window && Notification.permission === "default") {
    void Notification.requestPermission();
  }
}

function sendDesktopNotification(title, body) {
  if (!state.notifyOnFullTokens) return;
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(title, {
        body,
        icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>⚡</text></svg>",
      });
    } catch {
      // Fallback
    }
  }
}

function playFullChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();
    osc1.type = "sine";
    osc2.type = "triangle";
    osc1.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc1.frequency.setValueAtTime(880, ctx.currentTime + 0.15);
    osc2.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.15);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.8);
    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(ctx.destination);
    osc1.start();
    osc2.start();
    osc1.stop(ctx.currentTime + 0.85);
    osc2.stop(ctx.currentTime + 0.85);
  } catch {
    // ignore
  }
}

function checkTokenFullNotification(previous, current) {
  if (!current || !state.notifyOnFullTokens) return;

  state.notifiedFullWindows = state.notifiedFullWindows || new Set();

  const { notifications, updatedNotifiedSet } = detectRefilledQuotaWindows(
    previous,
    current,
    state.notifiedFullWindows,
  );
  state.notifiedFullWindows = updatedNotifiedSet;

  if (notifications.length > 0) {
    playFullChime();
    for (const item of notifications) {
      showToast(`⚡ [100% 완충] ${item.target.message}`);
      sendDesktopNotification("⚡ [Integrated Power] 100% 충전 완료", item.target.message);
    }
  }
}

function resolveLegacyTabTarget(value) {
  const normalized = String(value || "tokens").trim().toLowerCase().replace(/^#/, "").replace(/^view-/, "");
  const routes = {
    tokens: { view: "tokens" },
    home: { view: "tokens" },
    tasks: { view: "tokens", anchor: "workspace-tasks" },
    "workspace-tasks": { view: "tokens", anchor: "workspace-tasks" },
    agents: { view: "settings", anchor: "settings-agents" },
    "settings-agents": { view: "settings", anchor: "settings-agents" },
    logs: { view: "settings", anchor: "settings-logs" },
    "settings-logs": { view: "settings", anchor: "settings-logs" },
    connections: { view: "settings", anchor: "settings-connections" },
    "settings-connections": { view: "settings", anchor: "settings-connections" },
    settings: { view: "settings" },
  };
  return Object.hasOwn(routes, normalized) ? routes[normalized] : routes.tokens;
}

function initialTabTarget() {
  return new URLSearchParams(location.search).get("tab") || location.hash || "tokens";
}

function logsSectionActive() {
  return state.activeTab === "settings" && $("settings-logs")?.open === true;
}

function switchTab(targetTab) {
  const route = resolveLegacyTabTarget(targetTab);
  const view = route.view;
  state.activeTab = view;
  if (view !== "settings") setTokenCardEditing(false);
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.classList.toggle("active", link.dataset.section === view);
  });
  document.querySelectorAll(".view-section").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `view-${view}`);
  });

  const titles = {
    tokens: { eyebrow: "남은 쿼터", title: "토큰·작업" },
    settings: { eyebrow: route.anchor === "settings-logs" ? "진단" : route.anchor === "settings-agents" ? "연결" : route.anchor === "settings-connections" ? "연결" : "환경", title: "설정" },
  };
  const current = titles[view] || titles.tokens;
  if ($("page-eyebrow")) $("page-eyebrow").textContent = current.eyebrow;
  if ($("page-title")) $("page-title").textContent = current.title;

  if (route.anchor) {
    const anchor = $(route.anchor);
    const details = anchor?.matches("details") ? anchor : anchor?.closest("details");
    const wasOpen = details?.open === true;
    if (details) details.open = true;
    requestAnimationFrame(() => {
      anchor?.focus({ preventScroll: true });
      anchor?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    if (route.anchor === "settings-logs" && (wasOpen || !details)) void refreshLogs();
  }
}

const gaugeTicksEnabled = () => localStorage.getItem("ip_gauge_ticks") !== "false";

function renderHomeActivityRings(ts) {
  const hasGemini = typeof ts?.antigravityPercentage === "number" && Number.isFinite(ts.antigravityPercentage);
  const hasOpus = typeof ts?.opusPercentage === "number" && Number.isFinite(ts.opusPercentage);
  const hasCodex = typeof ts?.codexPercentage === "number" && Number.isFinite(ts.codexPercentage);

  const geminiPct = hasGemini ? Math.max(0, Math.min(100, ts.antigravityPercentage)) : 0;
  const opusPct = hasOpus ? Math.max(0, Math.min(100, ts.opusPercentage)) : 0;
  const codexPct = hasCodex ? Math.max(0, Math.min(100, ts.codexPercentage)) : 0;

  const cGemini = 464.95; // 2 * pi * 74
  const cOpus = 364.42;   // 2 * pi * 58
  const cCodex = 263.89;  // 2 * pi * 42

  const setRing = (id, c, pct) => {
    const el = $(id);
    if (!el) return;
    el.setAttribute("stroke-dasharray", String(c));
    const offset = c * (1 - pct / 100);
    el.setAttribute("stroke-dashoffset", String(offset));
  };

  setRing("ring-gemini-fill", cGemini, geminiPct);
  setRing("ring-opus-fill", cOpus, opusPct);
  setRing("ring-codex-fill", cCodex, codexPct);

  const geminiActive = isResetCountdownActive("5Hours", ts.antigravityResetTime);
  const opusActive = isResetCountdownActive("5Hours", ts.opusResetTime);
  const codexActive = isResetCountdownActive("5Hours", ts.codexResetTime);

  if ($("ring-metric-gemini")) $("ring-metric-gemini").textContent = hasGemini ? `${formatQuotaPercentage(geminiPct, 0, geminiActive)}%` : "미제공";
  if ($("ring-metric-opus")) $("ring-metric-opus").textContent = hasOpus ? `${formatQuotaPercentage(opusPct, 0, opusActive)}%` : "미제공";
  if ($("ring-metric-codex")) $("ring-metric-codex").textContent = hasCodex ? `${formatQuotaPercentage(codexPct, 0, codexActive)}%` : "미제공";

  const ringCenterStatus = $("ring-center-status");
  if (ringCenterStatus) {
    const activePcts = [];
    if (hasGemini) activePcts.push(geminiPct);
    if (hasOpus) activePcts.push(opusPct);
    if (hasCodex) activePcts.push(codexPct);
    const minPct = activePcts.length ? Math.min(...activePcts) : 100;
    if (minPct <= 15) {
      ringCenterStatus.textContent = "제한";
      ringCenterStatus.style.color = "var(--accent-rose)";
    } else if (minPct <= 30) {
      ringCenterStatus.textContent = "주의";
      ringCenterStatus.style.color = "var(--accent-amber)";
    } else {
      ringCenterStatus.textContent = "정상";
      ringCenterStatus.style.color = "var(--accent-emerald)";
    }
  }

  const lcs = ts?.localComputeStatus;
  const vramLabelEl = $("ring-label-vram");
  if ($("ring-metric-vram")) {
    if (lcs && Array.isArray(lcs.gpus) && lcs.gpus[0]) {
      const g = lcs.gpus[0];
      const usedGb = (g.vramUsedMb / 1024).toFixed(1);
      const totalGb = (g.vramTotalMb / 1024).toFixed(0);
      if (vramLabelEl) vramLabelEl.textContent = g.name ? `${g.name} VRAM` : "Local GPU VRAM";
      $("ring-metric-vram").textContent = `${usedGb} / ${totalGb} GB`;
    } else {
      if (vramLabelEl) vramLabelEl.textContent = "Local GPU VRAM";
      $("ring-metric-vram").textContent = "대기 (오프라인)";
    }
  }
}

function resolveAccountActiveFlags(acc, ideEmail, agy2Email) {
  const emailLower = acc?.email ? String(acc.email).toLowerCase() : "";
  const isIdeActive = Boolean(
    acc?.isIdeActive || (emailLower && ideEmail && emailLower === String(ideEmail).toLowerCase()),
  );
  const isAgy2Active = Boolean(
    acc?.isAgy2Active || (emailLower && agy2Email && emailLower === String(agy2Email).toLowerCase()),
  );
  return { isIdeActive, isAgy2Active };
}

function formatAccountActiveBadge(acc, isIdeActive, isAgy2Active, isLegacyFallback = false) {
  if (acc?.error) {
    return { text: "오류", className: "provider-state-tag critical", title: String(acc.error) };
  }
  if (isIdeActive && isAgy2Active) {
    return {
      text: "Active IDE · 2.0",
      className: "provider-state-tag online active-both",
      title: "Antigravity IDE 및 Antigravity 2.0 모두 로그인됨",
    };
  }
  if (isIdeActive) {
    return {
      text: "Active IDE",
      className: "provider-state-tag online active-ide",
      title: "Antigravity IDE에 로그인됨",
    };
  }
  if (isAgy2Active) {
    return {
      text: "Active 2.0",
      className: "provider-state-tag online active-agy2",
      title: "Antigravity 2.0에 로그인됨",
    };
  }
  if (acc?.email) {
    return {
      text: "연결됨",
      className: "provider-state-tag",
      title: "저장된 계정 (현재 IDE/2.0 비활성)",
    };
  }
  if (isLegacyFallback) {
    return {
      text: "연결됨",
      className: "provider-state-tag online",
      title: "Antigravity 연결됨",
    };
  }
  return {
    text: "미연결",
    className: "provider-state-tag",
    title: "연결된 계정 없음",
  };
}

function buildOrderedAntigravityAccounts(rawTs = {}) {
  const rawAccounts = rawTs?.accounts;
  const rawEntries = Array.isArray(rawAccounts)
    ? rawAccounts.filter((a) => a && a.email).map((a) => [a.email, a])
    : (rawAccounts && typeof rawAccounts === "object" ? Object.entries(rawAccounts) : []);

  const byLower = new Map();
  for (const [key, acc] of rawEntries) {
    const email = (acc && acc.email) || key;
    if (!email) continue;
    const lower = String(email).toLowerCase();
    byLower.set(lower, { ...(acc && typeof acc === "object" ? acc : {}), email: String(email) });
  }

  let ideEmail = rawTs?.activeIdeAccountEmail
    || [...byLower.values()].find((a) => a.isIdeActive)?.email
    || "";
  let agy2Email = rawTs?.activeAgy2AccountEmail
    || [...byLower.values()].find((a) => a.isAgy2Active)?.email
    || "";

  if (!ideEmail && !agy2Email && rawTs?.activeAccountEmail) {
    ideEmail = String(rawTs.activeAccountEmail);
  }

  if (ideEmail && !byLower.has(String(ideEmail).toLowerCase())) {
    byLower.set(String(ideEmail).toLowerCase(), { email: String(ideEmail), isIdeActive: true });
  }
  if (agy2Email && !byLower.has(String(agy2Email).toLowerCase())) {
    byLower.set(String(agy2Email).toLowerCase(), { email: String(agy2Email), isAgy2Active: true });
  }

  const normalized = [...byLower.values()].map((acc) => {
    const { isIdeActive, isAgy2Active } = resolveAccountActiveFlags(acc, ideEmail, agy2Email);
    return { ...acc, isIdeActive, isAgy2Active };
  });

  const ordered = [];
  const seen = new Set();
  const pushUnique = (acc) => {
    if (!acc || !acc.email) return;
    const lower = String(acc.email).toLowerCase();
    if (seen.has(lower)) return;
    seen.add(lower);
    ordered.push(acc);
  };

  const ideAcc = normalized.find((a) => a.isIdeActive) || findAccountByEmail(Object.fromEntries(normalized.map((a) => [a.email, a])), ideEmail);
  const agy2Acc = normalized.find((a) => a.isAgy2Active) || findAccountByEmail(Object.fromEntries(normalized.map((a) => [a.email, a])), agy2Email);
  pushUnique(ideAcc);
  pushUnique(agy2Acc);

  const remaining = normalized
    .filter((a) => !seen.has(String(a.email).toLowerCase()))
    .sort((a, b) => String(a.email).toLowerCase().localeCompare(String(b.email).toLowerCase()));
  for (const acc of remaining) pushUnique(acc);

  return { ordered, ideEmail, agy2Email };
}

function applyAccountCardHeader({ card, pillEl, emailEl, stateEl, errEl, acc, ideEmail, agy2Email, isLegacyFallback = false }) {
  if (card) {
    card.dataset.accountEmail = acc?.email || "";
  }
  if (pillEl) {
    const label = acc?.email || "Antigravity";
    pillEl.textContent = label;
    pillEl.title = label;
  }
  if (emailEl) {
    emailEl.textContent = "";
    emailEl.title = "";
    emailEl.style.display = "none";
  }
  if (stateEl) {
    const { isIdeActive, isAgy2Active } = resolveAccountActiveFlags(acc, ideEmail, agy2Email);
    const badge = formatAccountActiveBadge(acc, isIdeActive, isAgy2Active, isLegacyFallback);
    stateEl.textContent = badge.text;
    stateEl.className = badge.className;
    stateEl.title = badge.title;
  }
  if (errEl) {
    if (acc?.error) {
      errEl.textContent = `오류: ${acc.error}`;
      errEl.style.display = "";
      errEl.style.fontSize = "11px";
      errEl.style.color = "var(--accent-rose)";
      errEl.style.padding = "6px 8px";
      errEl.style.background = "rgba(239, 68, 68, 0.1)";
      errEl.style.borderRadius = "6px";
      errEl.style.marginBottom = "8px";
    } else {
      errEl.textContent = "";
      errEl.style.display = "none";
    }
  }
}

function findAccountByEmail(accountsObj, email) {
  if (!email || !accountsObj || typeof accountsObj !== "object") return null;
  if (accountsObj[email]) return accountsObj[email];
  const lower = String(email).toLowerCase();
  const match = Object.entries(accountsObj).find(([key]) => String(key).toLowerCase() === lower);
  return match ? match[1] : null;
}

function getPrimaryAccount(ts) {
  const accountsObj = Array.isArray(ts?.accounts)
    ? Object.fromEntries(ts.accounts.map((a) => [a.email, a]))
    : (ts?.accounts && typeof ts.accounts === "object" ? ts.accounts : {});
  const accountEntries = Object.entries(accountsObj);
  if (!accountEntries.length) return null;

  const byIdeEmail = findAccountByEmail(accountsObj, ts?.activeIdeAccountEmail);
  if (byIdeEmail) return byIdeEmail;

  const ideActive = accountEntries.find(([, a]) => a && a.isIdeActive);
  if (ideActive) return ideActive[1];

  const byAgy2Email = findAccountByEmail(accountsObj, ts?.activeAgy2AccountEmail);
  if (byAgy2Email) return byAgy2Email;

  const agy2Active = accountEntries.find(([, a]) => a && a.isAgy2Active);
  if (agy2Active) return agy2Active[1];

  const byActiveEmail = findAccountByEmail(accountsObj, ts?.activeAccountEmail);
  if (byActiveEmail) return byActiveEmail;

  // Never depend on key insertion order (it changes with response timing).
  return [...accountEntries].sort(([a], [b]) => a.localeCompare(b))[0][1];
}

const ACCOUNT_SCOPED_QUOTA_KEY = /^(antigravity|argon|opus)/;

// An account's quota is shown only from that account's own entry. The top-level
// antigravity/argon/opus fields belong to whichever account the IDE picked as
// primary on that cycle, so they are never used as a substitute (a missing value
// stays "unavailable" instead of showing another account's number).
function getPrimaryTokenStatus(ts = {}, primaryAcc) {
  if (!primaryAcc) return ts;
  const base = Object.fromEntries(
    Object.entries(ts).filter(([key]) => !ACCOUNT_SCOPED_QUOTA_KEY.test(key)),
  );
  const scoped = Object.fromEntries(
    Object.entries(primaryAcc).filter(([key]) => ACCOUNT_SCOPED_QUOTA_KEY.test(key)),
  );
  return {
    ...base,
    ...scoped,
    activeAccountEmail: primaryAcc.email,
  };
}

function getEffectiveTokenStatus() {
  const ts = state.tokenStatus || {};
  const primaryAcc = getPrimaryAccount(ts);
  return getPrimaryTokenStatus(ts, primaryAcc);
}

function createPrewarmButton(prewarmModel, windowId) {
  const btn = document.createElement("button");
  btn.className = "prewarm-action apple-tactile";
  btn.type = "button";
  btn.dataset.prewarmWindow = prewarmModel;
  btn.dataset.windowId = windowId;

  const sFull = document.createElement("span");
  sFull.className = "prewarm-action-full";
  sFull.textContent = "⚡ Pre-warm";
  const sMed = document.createElement("span");
  sMed.className = "prewarm-action-medium";
  sMed.textContent = "⚡ Prewarm";
  const sShort = document.createElement("span");
  sShort.className = "prewarm-action-short";
  sShort.textContent = "⚡ Pre";
  btn.append(sFull, sMed, sShort);
  return btn;
}

function createQuotaRowSkeleton(windowName, prewarmModel, windowId, hasPrewarm) {
  const row = document.createElement("div");
  row.className = "quota-window-row";

  const info = document.createElement("div");
  info.className = "window-info";
  const nameEl = document.createElement("span");
  nameEl.className = "window-name";
  nameEl.textContent = windowName;
  const valEl = document.createElement("span");
  valEl.className = "window-val";
  valEl.textContent = "--% remaining";
  info.append(nameEl, valEl);

  let footer = null;
  const countdown = document.createElement("p");
  countdown.className = "window-countdown";
  countdown.textContent = "· Waiting for quota";

  if (hasPrewarm) {
    footer = document.createElement("div");
    footer.className = "quota-window-footer";
    footer.appendChild(countdown);
    footer.appendChild(createPrewarmButton(prewarmModel, windowId));
  }

  const track = document.createElement("div");
  track.className = "progress-track";
  const bar = document.createElement("div");
  bar.className = `progress-fill ${prewarmModel === "opus" ? "opus" : "gemini"}`;
  bar.style.width = "0%";
  track.appendChild(bar);

  const tokens = document.createElement("p");
  tokens.className = "window-tokens";

  row.append(info, footer || countdown, track, tokens);
  return row;
}

function renderAccountCard(acc, grid, anchorEl, ideEmail = "", agy2Email = "") {
  const slug = acc.email.replace(/[^a-zA-Z0-9_-]/g, "_");
  const cardId = `provider-account-${slug}`;
  const dataProvider = `account:${acc.email}`;
  let card = document.getElementById(cardId);

  if (!card) {
    card = document.createElement("div");
    card.className = "card provider-card liquid-card";
    card.id = cardId;
    card.dataset.provider = dataProvider;
    card.dataset.accountEmail = acc.email;

    const header = document.createElement("div");
    header.className = "provider-header";

    const pill = document.createElement("span");
    pill.className = "provider-pill";
    pill.dataset.ref = "pill";

    const emailTag = document.createElement("span");
    emailTag.className = "account-email-tag";
    emailTag.dataset.ref = "email";

    const stateTag = document.createElement("span");
    stateTag.className = "provider-state-tag";
    stateTag.dataset.ref = "state";

    const prewarmBtn = document.createElement("button");
    prewarmBtn.className = "prewarm-settings-btn apple-tactile";
    prewarmBtn.type = "button";
    prewarmBtn.dataset.prewarmTarget = "antigravity-2";
    prewarmBtn.title = "프리웜 설정";
    prewarmBtn.textContent = "⚙ 프리웜";

    const toggleBtn = document.createElement("button");
    toggleBtn.className = "provider-toggle apple-tactile";
    toggleBtn.type = "button";
    toggleBtn.dataset.provider = dataProvider;
    toggleBtn.title = "이 쿼터 카드 숨기기";
    toggleBtn.dataset.ref = "toggle";
    toggleBtn.textContent = "숨기기";

    header.append(pill, emailTag, stateTag, prewarmBtn, toggleBtn);

    const models = document.createElement("div");
    models.className = "provider-models";
    models.dataset.ref = "models";

    const errBanner = document.createElement("div");
    errBanner.className = "account-error-banner";
    errBanner.style.display = "none";
    errBanner.dataset.ref = "errorBanner";
    models.appendChild(errBanner);

    // 1. Gemini block
    const geminiBlock = document.createElement("div");
    geminiBlock.className = "model-block";
    geminiBlock.dataset.modelGroup = "gemini";
    const geminiTitleRow = document.createElement("div");
    geminiTitleRow.className = "model-name-row";
    const geminiH4 = document.createElement("h4");
    geminiH4.textContent = "Gemini";
    const geminiPrewarmBtn = createPrewarmButton("antigravity", "gemini-5h");
    geminiTitleRow.append(geminiH4, geminiPrewarmBtn);
    geminiBlock.appendChild(geminiTitleRow);

    const gemini5hRow = createQuotaRowSkeleton("5Hours", "antigravity", "gemini-5h", false);
    gemini5hRow.dataset.rowId = "gemini-5h";
    const geminiWeeklyRow = createQuotaRowSkeleton("Weekly", "antigravity", "gemini-weekly", true);
    geminiWeeklyRow.dataset.rowId = "gemini-weekly";
    geminiBlock.append(gemini5hRow, geminiWeeklyRow);

    // 2. Claude block
    const claudeBlock = document.createElement("div");
    claudeBlock.className = "model-block";
    claudeBlock.dataset.modelGroup = "opus";
    claudeBlock.style.marginTop = "14px";
    claudeBlock.style.paddingTop = "14px";
    claudeBlock.style.borderTop = "1px solid var(--glass-border-subtle)";
    const claudeTitleRow = document.createElement("div");
    claudeTitleRow.className = "model-name-row";
    const claudeH4 = document.createElement("h4");
    claudeH4.textContent = "Claude";
    const claudePrewarmBtn = createPrewarmButton("opus", "opus-5h");
    claudeTitleRow.append(claudeH4, claudePrewarmBtn);
    claudeBlock.appendChild(claudeTitleRow);

    const claude5hRow = createQuotaRowSkeleton("5Hours", "opus", "opus-5h", false);
    claude5hRow.dataset.rowId = "opus-5h";
    const claudeWeeklyRow = createQuotaRowSkeleton("Weekly", "opus", "opus-weekly", true);
    claudeWeeklyRow.dataset.rowId = "opus-weekly";
    claudeBlock.append(claude5hRow, claudeWeeklyRow);

    models.append(geminiBlock, claudeBlock);
    card.append(header, models);

    if (anchorEl) {
      grid.insertBefore(card, anchorEl);
    } else {
      grid.appendChild(card);
    }
  }

  updateAccountCardData(card, acc, ideEmail, agy2Email);
  return card;
}

function syncModelBlockVisibility(cardEl, windows) {
  if (!cardEl) return [];
  const groups = [
    {
      key: "gemini",
      label: "Gemini",
      available: !windows["gemini-5h"]?.unavailable || !windows["gemini-weekly"]?.unavailable,
    },
    {
      key: "opus",
      label: "Claude",
      available: !windows["opus-5h"]?.unavailable || !windows["opus-weekly"]?.unavailable,
    },
  ];
  const hasAny = groups.some((g) => g.available);
  const hiddenLabels = [];
  let visibleIdx = 0;

  for (const g of groups) {
    const block = cardEl.querySelector(`.model-block[data-model-group="${g.key}"]`);
    if (!block) continue;
    const hide = hasAny && !g.available;
    block.style.display = hide ? "none" : "";
    if (hide) {
      hiddenLabels.push(g.label);
    } else {
      if (visibleIdx === 0) {
        block.style.marginTop = "0";
        block.style.paddingTop = "0";
        block.style.borderTop = "none";
      } else {
        block.style.marginTop = "14px";
        block.style.paddingTop = "14px";
        block.style.borderTop = "1px solid var(--glass-border-subtle)";
      }
      visibleIdx += 1;
    }
  }
  return hiddenLabels;
}

function updateAccountCardData(card, acc, ideEmail = "", agy2Email = "") {
  applyAccountCardHeader({
    card,
    pillEl: card.querySelector('[data-ref="pill"]'),
    emailEl: card.querySelector('[data-ref="email"]'),
    stateEl: card.querySelector('[data-ref="state"]'),
    errEl: card.querySelector('[data-ref="errorBanner"]'),
    acc,
    ideEmail,
    agy2Email,
    isLegacyFallback: false,
  });

  const accTs = getPrimaryTokenStatus({}, acc);
  const windows = {
    "gemini-5h": buildTokenMetric("5Hours", accTs, "antigravity", "Gemini 5Hours", "antigravityWeekly"),
    "gemini-weekly": buildTokenMetric("Weekly", accTs, "antigravityWeekly", "Gemini Weekly"),
    "opus-5h": buildTokenMetric("5Hours", accTs, "opus", "Claude 5Hours", "opusWeekly"),
    "opus-weekly": buildTokenMetric("Weekly", accTs, "opusWeekly", "Claude Weekly"),
  };

  const noDataText = state.tokenStatusError ? "쿼터 갱신 실패" : "쿼터 대기 중";
  for (const [id, m] of Object.entries(windows)) {
    const row = card.querySelector(`[data-row-id="${id}"]`);
    if (!row) continue;
    const valEl = row.querySelector(".window-val");
    if (valEl) {
      valEl.textContent = m.unavailable
        ? noDataText
        : m.isWeeklyExhausted
          ? "0.00% remaining (Weekly exhausted)"
          : `${formatQuotaPercentage(m.percentage, 2, m.isActiveCountdown)}% remaining`;
      valEl.title = m.tooltip || "";
    }
    const countdownEl = row.querySelector(".window-countdown");
    if (countdownEl) {
      countdownEl.textContent = m.refreshFull || `· ${noDataText}`;
      countdownEl.title = m.tooltip || "";
    }
    const prewarmBtn = card.querySelector(`.prewarm-action[data-window-id="${id}"]`) || row.querySelector(".prewarm-action");
    if (prewarmBtn) {
      const model = prewarmModelByWindow[id];
      const windowType = id.endsWith("-weekly") ? "weekly" : "5h";
      const target = PREWARM_TARGETS.find((c) => c.model === model && (c.window === windowType || (!c.window && windowType === "5h")));
      const allowed = Boolean(target && canTriggerPrewarm(m));
      const activeWindowId = id;
      const activeMetric = m;
      const reason = activeMetric.unavailable
        ? "쿼터 정보를 확인할 수 없습니다."
        : activeMetric.isWeeklyExhausted
          ? "주간 쿼터 소진으로 프리웜을 실행할 수 없습니다."
          : !allowed && activeMetric.refreshFull
            ? `재충전 중입니다 (${activeMetric.refreshFull}).`
            : "쿼터가 100%이고 시간이 꽉 차 있을 때 실행할 수 있습니다.";
      prewarmBtn.disabled = !allowed;
      prewarmBtn.title = allowed
        ? "100% 대기 윈도우에 최소 영문 핑(say hi) 후 즉시 취소하여 브로커에 프리웜 실행을 요청합니다. 원격 타이머 시작 여부는 요청 시점에는 확인되지 않습니다."
        : reason;
      prewarmBtn.setAttribute("aria-label", `${target?.displayName || id} pre-warm${allowed ? "" : ` disabled: ${reason}`}`);
      prewarmBtn.onclick = allowed ? () => window.triggerPrewarmWindow && window.triggerPrewarmWindow(activeWindowId, acc.email) : null;
    }
    const bar = row.querySelector(".progress-fill");
    if (bar) {
      const displayPct = typeof m.displayPercentage === "number" ? m.displayPercentage : m.percentage;
      bar.style.width = `${Math.max(0, Math.min(100, displayPct ?? 0))}%`;
      bar.classList.toggle("warning", m.tone === "warning");
      bar.classList.toggle("critical", m.tone === "critical");
      bar.title = m.tooltip || "";
    }
    if (gaugeTicksEnabled()) {
      const track = bar && bar.parentElement;
      if (track && track.classList.contains("progress-track")) {
        let ticks = track.querySelector(".progress-ticks");
        if (!ticks) {
          ticks = document.createElement("div");
          ticks.className = "progress-ticks";
          track.appendChild(ticks);
        }
        const segments = id.endsWith("weekly") ? 7 : 5;
        ticks.dataset.segments = String(segments);
        ticks.style.backgroundImage = buildGaugeTickGradient(segments);
        ticks.style.display = "";
      }
    } else if (bar) {
      const track = bar.parentElement;
      const ticks = track && track.querySelector(".progress-ticks");
      if (ticks) ticks.style.display = "none";
    }
    const tokensEl = row.querySelector(".window-tokens");
    if (tokensEl) {
      const p = prefixOf[id];
      const text = absoluteTokenText(accTs[`${p}TokensLeft`], accTs[`${p}Max`], accTs[`${p}EstimatedAbsolute`]);
      tokensEl.textContent = text || "";
    }
  }
  return syncModelBlockVisibility(card, windows);
}

function updateProviderMetrics(prefix, accTs, email, cardEl) {
  const windows = {
    "gemini-5h": buildTokenMetric("5Hours", accTs, "antigravity", "Gemini 5Hours", "antigravityWeekly"),
    "gemini-weekly": buildTokenMetric("Weekly", accTs, "antigravityWeekly", "Gemini Weekly"),
    "opus-5h": buildTokenMetric("5Hours", accTs, "opus", "Claude 5Hours", "opusWeekly"),
    "opus-weekly": buildTokenMetric("Weekly", accTs, "opusWeekly", "Claude Weekly"),
  };
  const noDataText = state.tokenStatusError ? "쿼터 갱신 실패" : "쿼터 대기 중";
  for (const [id, m] of Object.entries(windows)) {
    const elId = prefix ? `${prefix}-${id}` : id;
    const label = $(`label-${elId}`);
    if (label) {
      label.textContent = m.unavailable
        ? noDataText
        : m.isWeeklyExhausted
          ? "0.00% remaining (Weekly exhausted)"
          : `${formatQuotaPercentage(m.percentage, 2, m.isActiveCountdown)}% remaining`;
      label.title = m.tooltip || "";
    }
    const reset = $(`reset-${elId}`);
    if (reset) {
      reset.textContent = m.refreshFull || `· ${noDataText}`;
      reset.title = m.tooltip || "";
      reset.style.cursor = "";
      reset.onclick = null;
    }
    const prewarmButton = $(`prewarm-${elId}`);
    if (prewarmButton) {
      const model = prewarmModelByWindow[id];
      const windowType = id.endsWith("-weekly") ? "weekly" : "5h";
      const target = PREWARM_TARGETS.find((c) => c.model === model && (c.window === windowType || (!c.window && windowType === "5h")));
      const allowed = Boolean(target && canTriggerPrewarm(m));
      const activeWindowId = id;
      const activeMetric = m;
      const reason = activeMetric.unavailable
        ? "쿼터 정보를 확인할 수 없습니다."
        : activeMetric.isWeeklyExhausted
          ? "주간 쿼터 소진으로 프리웜을 실행할 수 없습니다."
          : !allowed && activeMetric.refreshFull
            ? `재충전 중입니다 (${activeMetric.refreshFull}).`
            : "쿼터가 100%이고 시간이 꽉 차 있을 때 실행할 수 있습니다.";
      prewarmButton.disabled = !allowed;
      prewarmButton.title = allowed
        ? "100% 대기 윈도우에 최소 영문 핑(say hi) 후 즉시 취소하여 브로커에 프리웜 실행을 요청합니다. 원격 타이머 시작 여부는 요청 시점에는 확인되지 않습니다."
        : reason;
      prewarmButton.setAttribute("aria-label", `${target?.displayName || id} pre-warm${allowed ? "" : ` disabled: ${reason}`}`);
      prewarmButton.onclick = allowed ? () => window.triggerPrewarmWindow && window.triggerPrewarmWindow(activeWindowId, email) : null;
    }
    const bar = $(`bar-${elId}`);
    if (bar) {
      const displayPct = typeof m.displayPercentage === "number" ? m.displayPercentage : m.percentage;
      bar.style.width = `${Math.max(0, Math.min(100, displayPct ?? 0))}%`;
      bar.classList.toggle("warning", m.tone === "warning");
      bar.classList.toggle("critical", m.tone === "critical");
      bar.title = m.tooltip || "";
    }
    if (gaugeTicksEnabled()) {
      const track = bar && bar.parentElement;
      if (track && track.classList.contains("progress-track")) {
        let ticks = track.querySelector(".progress-ticks");
        if (!ticks) {
          ticks = document.createElement("div");
          ticks.className = "progress-ticks";
          track.appendChild(ticks);
        }
        const segments = id.endsWith("weekly") ? 7 : 5;
        ticks.dataset.segments = String(segments);
        ticks.style.backgroundImage = buildGaugeTickGradient(segments);
        ticks.style.display = "";
      }
    } else if (bar) {
      const track = bar.parentElement;
      const ticks = track && track.querySelector(".progress-ticks");
      if (ticks) ticks.style.display = "none";
    }
    const abs = $(`tokens-${elId}`);
    if (abs) {
      const p = prefixOf[id];
      const text = absoluteTokenText(accTs[`${p}TokensLeft`], accTs[`${p}Max`], accTs[`${p}EstimatedAbsolute`]);
      abs.textContent = text || "";
    }
  }
  return syncModelBlockVisibility(cardEl, windows);
}

function renderTokens() {
  const barEl = $("account-selector-bar");
  if (barEl) barEl.style.display = "none";

  const rawTs = state.tokenStatus || {};
  const { ordered: orderedAccounts, ideEmail, agy2Email } = buildOrderedAntigravityAccounts(rawTs);

  // Activity rings on Home follow primary active account (IDE -> 2.0 -> alphabetical)
  const primaryAcc = orderedAccounts[0] || getPrimaryAccount(rawTs);
  const ts = getPrimaryTokenStatus(rawTs, primaryAcc);
  renderHomeActivityRings(ts);

  // 2. Update Slot 1 (#provider-antigravity) — account-centric banner + dynamic IDE/2.0 ACTIVE badge
  const slot1Acc = orderedAccounts[0] || null;
  const card1 = $("provider-antigravity");
  applyAccountCardHeader({
    card: card1,
    pillEl: $("antigravity-provider-pill") || document.querySelector("#provider-antigravity .provider-pill"),
    emailEl: $("antigravity-account-email") || document.querySelector("#provider-antigravity .account-email-tag"),
    stateEl: $("antigravity-provider-state-tag") || document.querySelector("#provider-antigravity .provider-state-tag"),
    errEl: $("antigravity-account-error"),
    acc: slot1Acc,
    ideEmail,
    agy2Email,
    isLegacyFallback: orderedAccounts.length === 0,
  });
  const hiddenEntries = [];
  const slot1Ts = orderedAccounts.length === 0
    ? rawTs
    : (slot1Acc ? getPrimaryTokenStatus(rawTs, slot1Acc) : {});
  const slot1Hidden = updateProviderMetrics("", slot1Ts, slot1Acc?.email, card1);
  if (slot1Hidden.length) hiddenEntries.push(`${slot1Acc?.email || "default"}=[${slot1Hidden.join(", ")}]`);

  // 3. Update Slot 2 (#provider-antigravity-2) — visible only when 2+ distinct accounts exist
  const slot2Acc = orderedAccounts[1] || null;
  const card2 = $("provider-antigravity-2");
  if (slot2Acc) {
    if (card2) {
      card2.dataset.slotEmpty = "false";
      card2.style.display = "";
    }
    applyAccountCardHeader({
      card: card2,
      pillEl: $("antigravity-2-provider-pill") || document.querySelector("#provider-antigravity-2 .provider-pill"),
      emailEl: $("antigravity-2-account-email") || document.querySelector("#provider-antigravity-2 .account-email-tag"),
      stateEl: $("antigravity-2-provider-state-tag") || document.querySelector("#provider-antigravity-2 .provider-state-tag"),
      errEl: $("antigravity-2-account-error"),
      acc: slot2Acc,
      ideEmail,
      agy2Email,
      isLegacyFallback: false,
    });
    const slot2Hidden = updateProviderMetrics("agy2", getPrimaryTokenStatus(rawTs, slot2Acc), slot2Acc.email, card2);
    if (slot2Hidden.length) hiddenEntries.push(`${slot2Acc.email}=[${slot2Hidden.join(", ")}]`);
  } else if (card2) {
    card2.dataset.slotEmpty = "true";
    card2.dataset.accountEmail = "";
    card2.style.display = "none";
  }

  // 4. Update Group 2: OpenAI (Codex 5h & Weekly)
  const noDataText = state.tokenStatusError ? "쿼터 갱신 실패" : "쿼터 대기 중";
  const codexWindows = {
    "codex-5h": buildTokenMetric("5Hours", ts, "codex", "ChatGPT 5Hours", "codexWeekly"),
    "codex-weekly": buildTokenMetric("Weekly", ts, "codexWeekly", "ChatGPT Weekly"),
  };
  for (const [id, m] of Object.entries(codexWindows)) {
    const label = $(`label-${id}`);
    if (label) {
      label.textContent = m.unavailable
        ? noDataText
        : m.isWeeklyExhausted
          ? "0.00% remaining (Weekly exhausted)"
          : `${formatQuotaPercentage(m.percentage, 2, m.isActiveCountdown)}% remaining`;
      label.title = m.tooltip || "";
    }
    const reset = $(`reset-${id}`);
    if (reset) {
      reset.textContent = m.refreshFull || `· ${noDataText}`;
      reset.title = m.tooltip || "";
    }
    const prewarmButton = $(`prewarm-${id}`);
    if (prewarmButton) {
      const model = prewarmModelByWindow[id];
      const windowType = id.endsWith("-weekly") ? "weekly" : "5h";
      const target = PREWARM_TARGETS.find((c) => c.model === model && (c.window === windowType || (!c.window && windowType === "5h")));
      const allowed = Boolean(target && canTriggerPrewarm(m));
      const reason = m.unavailable
        ? "쿼터 정보를 확인할 수 없습니다."
        : m.isWeeklyExhausted
          ? "주간 쿼터 소진으로 프리웜을 실행할 수 없습니다."
          : !allowed && m.refreshFull
            ? `재충전 중입니다 (${m.refreshFull}).`
            : "쿼터가 100%이고 시간이 꽉 차 있을 때 실행할 수 있습니다.";
      prewarmButton.disabled = !allowed;
      prewarmButton.title = allowed
        ? "100% 대기 윈도우에 최소 영문 핑(say hi) 후 즉시 취소하여 브로커에 프리웜 실행을 요청합니다. 원격 타이머 시작 여부는 요청 시점에는 확인되지 않습니다."
        : reason;
      prewarmButton.setAttribute("aria-label", `${target?.displayName || id} pre-warm${allowed ? "" : ` disabled: ${reason}`}`);
      prewarmButton.onclick = allowed ? () => window.triggerPrewarmWindow && window.triggerPrewarmWindow(id) : null;
    }
    const bar = $(`bar-${id}`);
    if (bar) {
      const displayPct = typeof m.displayPercentage === "number" ? m.displayPercentage : m.percentage;
      bar.style.width = `${Math.max(0, Math.min(100, displayPct ?? 0))}%`;
      bar.classList.toggle("warning", m.tone === "warning");
      bar.classList.toggle("critical", m.tone === "critical");
      bar.title = m.tooltip || "";
    }
    if (gaugeTicksEnabled()) {
      const track = bar && bar.parentElement;
      if (track && track.classList.contains("progress-track")) {
        let ticks = track.querySelector(".progress-ticks");
        if (!ticks) {
          ticks = document.createElement("div");
          ticks.className = "progress-ticks";
          track.appendChild(ticks);
        }
        const segments = id.endsWith("weekly") ? 7 : 5;
        ticks.dataset.segments = String(segments);
        ticks.style.backgroundImage = buildGaugeTickGradient(segments);
        ticks.style.display = "";
      }
    } else if (bar) {
      const track = bar.parentElement;
      const ticks = track && track.querySelector(".progress-ticks");
      if (ticks) ticks.style.display = "none";
    }
    const abs = $(`tokens-${id}`);
    if (abs) {
      const p = prefixOf[id];
      const text = absoluteTokenText(ts[`${p}TokensLeft`], ts[`${p}Max`], ts[`${p}EstimatedAbsolute`]);
      abs.textContent = text || "";
    }
  }

  // 5. Render any remaining 3rd+ accounts dynamically
  const grid = document.querySelector(".token-providers-grid");
  const otherAccounts = orderedAccounts.slice(2);

  const validSlugs = new Set();
  if (grid) {
    const openaiCard = $("provider-openai");
    for (const acc of otherAccounts) {
      if (!acc || !acc.email) continue;
      const slug = acc.email.replace(/[^a-zA-Z0-9_-]/g, "_");
      validSlugs.add(slug);
      const card = renderAccountCard(acc, grid, openaiCard, ideEmail, agy2Email);
      const extraHidden = card ? syncModelBlockVisibility(card, {
        "gemini-5h": { unavailable: acc.antigravityPercentage == null },
        "gemini-weekly": { unavailable: acc.antigravityWeeklyPercentage == null },
        "argon-5h": { unavailable: acc.argonPercentage == null },
        "argon-weekly": { unavailable: acc.argonWeeklyPercentage == null },
        "opus-5h": { unavailable: acc.opusPercentage == null },
        "opus-weekly": { unavailable: acc.opusWeeklyPercentage == null },
      }) : [];
      if (extraHidden.length) hiddenEntries.push(`${acc.email}=[${extraHidden.join(", ")}]`);
    }

    grid.querySelectorAll(":scope > [id^='provider-account-']").forEach((el) => {
      const slug = el.id.replace("provider-account-", "");
      if (!validSlugs.has(slug)) {
        el.remove();
      }
    });
  }

  const hiddenKey = hiddenEntries.join("; ");
  if (hiddenKey !== state.lastLoggedHiddenGroupsKey) {
    state.lastLoggedHiddenGroupsKey = hiddenKey;
    if (hiddenKey) {
      recordRecentEvent(`미제공 쿼터 그룹 자동 숨김 (API 미반환): ${hiddenKey}`);
    }
  }

  if (providerDndController) {
    providerDndController.bindAll();
    providerDndController.restoreOrder();
  }
  applyProviderVisibility();

  const summary = calculateCapacitySummary(ts);
  const summaryEl = $("token-capacity-summary");
  if (summaryEl) {
    summaryEl.replaceChildren();
    if (summary) {
      const toneClass = `summary-${capacityTone(summary.lowest.percentage)}`;
      summaryEl.append(
        node("span", `남은 쿼터 최대: ${summary.strongest.label} ${summary.strongest.percentage.toFixed(0)}%`, "summary-pill"),
        node("span", `남은 쿼터 최소: ${summary.lowest.label} ${summary.lowest.percentage.toFixed(0)}%`, `summary-pill ${toneClass}`),
      );
      summaryEl.style.display = "";
    } else {
      summaryEl.style.display = "none";
    }
  }

  renderPrewarmToolbar();

  const codexTag = $("openai-status-tag");
  if (codexTag) {
    const codexWorking = ts.codexState === "working";
    const existingText = codexTag.textContent || "";
    const planMatch = existingText.match(/^(구독:\s*[^·]+)/);
    const planPrefix = ts.codexPlan
      ? `구독: ${ts.codexPlan}`
      : (planMatch ? planMatch[1].trim() : "구독: Plus");
    codexTag.textContent = codexWorking ? `${planPrefix} · 작업 중` : planPrefix;
    codexTag.className = `provider-state-tag ${codexWorking ? "online" : ""}`.trim();
  }

  const routingLabel = { normal: "정상", degraded: "저하", restricted: "제한", critical: "제한", unknown: "확인중" };
  const routing = ts.taskRouting || ts.recommendedTaskWeight || "unknown";
  const routingBadge = $("task-routing-badge");
  if (routingBadge) {
    const cssClass = routing === "critical" ? "restricted" : routing;
    routingBadge.className = `task-routing-pill ${cssClass}`.trim();
    routingBadge.textContent = routingLabel[routing] || routing;
  }

  const du = ts.claudeDirectUsage || ts.directUsage;
  const hasClaudeData = du && ((du.sevenDaysTokens > 0) || (du.eventCount > 0) || (du.today?.eventCount > 0) || (du.sevenDays?.eventCount > 0));
  
  const claudeTag = $("claude-status-tag");
  if (claudeTag) {
    const tagText = hasClaudeData ? "기록 있음" : "기록 없음";
    claudeTag.textContent = tagText;
    claudeTag.className = "provider-state-tag";
  }

  const todayTok = du?.todayTokens ?? du?.today?.totalTokens ?? 0;
  const todayBillable = du?.todayPaidTokens ?? du?.today?.billableTokens;
  const sevenDayTok = du?.sevenDaysTokens ?? du?.sevenDays?.totalTokens ?? 0;
  const sevenDayEvents = du?.eventCount ?? du?.sevenDays?.eventCount ?? 0;

  if ($("claude-today-tokens")) {
    const el = $("claude-today-tokens");
    el.replaceChildren();
    el.append(
      document.createTextNode(`${todayTok.toLocaleString()} `),
      node("span", "tokens", "unit-label")
    );
  }
  if ($("claude-today-billable")) $("claude-today-billable").textContent = todayBillable === undefined ? "Unavailable" : todayBillable.toLocaleString();
  if ($("claude-7d-tokens")) {
    const el = $("claude-7d-tokens");
    el.replaceChildren();
    el.append(
      document.createTextNode(`${sevenDayTok.toLocaleString()} `),
      node("span", "tokens", "unit-label")
    );
  }
  if ($("claude-7d-events")) $("claude-7d-events").textContent = `${sevenDayEvents}건`;

  const sourcesList = Array.isArray(du?.sources) && du.sources.length ? du.sources.join(", ") : "Claude API/CLI/Cowork 사용 기록이 없습니다.";
  if ($("claude-sources-text")) $("claude-sources-text").textContent = sourcesList;

  const lastUsedStr = du?.lastUsedAt || du?.lastMeasuredAt;
  if ($("claude-last-used")) {
    if (lastUsedStr) {
      try {
        const d = new Date(lastUsedStr);
        $("claude-last-used").textContent = Number.isNaN(d.getTime()) ? lastUsedStr : d.toLocaleTimeString();
      } catch {
        $("claude-last-used").textContent = lastUsedStr;
      }
    } else {
      $("claude-last-used").textContent = "사용 기록 없음";
    }
  }

  const lcs = ts.localComputeStatus || {};
  const badge = localServerBadge(lcs.endpointHealth, lcs.loadedModels, lcs.programName);
  const localTag = $("local-llm-status-tag");
  if (localTag) {
    const tagClass = badge.tone === "active" ? "online" : badge.tone === "idle" ? "idle" : "";
    localTag.textContent = badge.text;
    localTag.className = `provider-state-tag ${tagClass}`.trim();
    localTag.title = badge.text;
  }
  const loadedModelEl = $("local-loaded-model");
  if (loadedModelEl) loadedModelEl.textContent = localLoadedModelLabel(lcs.loadedModels);
  const endpointEl = $("local-endpoint-health");
  if (endpointEl) {
    const health = typeof lcs.endpointHealth === "string" ? lcs.endpointHealth : "offline";
    const running = health === "ok" || health === "idle";
    endpointEl.textContent = running
      ? `${health === "ok" ? "정상" : "대기"} (${lcs.programName || "server"})`
      : "오프라인";
  }

  const gpuContainer = $("gpu-status-container");
  if (gpuContainer && lcs && Array.isArray(lcs.gpus) && lcs.gpus.length) {
    gpuContainer.replaceChildren();
    lcs.gpus.forEach((gpu) => {
      const vramPct = gpu.vramTotalMb > 0 ? Math.round((gpu.vramUsedMb / gpu.vramTotalMb) * 1000) / 10 : 0;
      const card = document.createElement("div");
      card.className = "gpu-block";
      card.style.marginTop = "8px";
      card.style.padding = "8px";
      card.style.background = "var(--glass-surface-subtle)";
      card.style.borderRadius = "8px";
      card.style.border = "1px solid var(--glass-border-subtle)";

      const title = node("div", `GPU ${gpu.id}: ${gpu.name}`);
      title.style.fontWeight = "700";
      title.style.fontSize = "12px";
      title.style.color = "var(--text-main)";
      title.style.marginBottom = "6px";
      card.append(title);

      const utilBox = node("div");
      utilBox.style.display = "flex";
      utilBox.style.flexDirection = "column";
      utilBox.style.gap = "2px";
      utilBox.style.marginBottom = "6px";

      const utilRow = node("div");
      utilRow.style.display = "flex";
      utilRow.style.justifyContent = "space-between";
      utilRow.style.fontSize = "11.5px";
      const utilLabel = node("span", "GPU Utilization");
      utilLabel.style.color = "var(--text-muted)";
      const utilVal = node("span", `${gpu.utilizationPercentage}% current load · `);
      utilVal.style.color = "var(--text-main)";
      utilVal.style.fontWeight = "600";
      const pwr = node("span", `${gpu.powerDrawW !== undefined ? gpu.powerDrawW.toFixed(2) + "W" : "-"} / ${gpu.powerLimitW !== undefined ? gpu.powerLimitW.toFixed(1) + "W" : "-"}`);
      pwr.style.color = "var(--accent-amber)";
      utilVal.append(pwr);
      utilRow.append(utilLabel, utilVal);

      const utilTrack = node("div", undefined, "progress-track");
      utilTrack.style.height = "5px";
      const utilFill = node("div", undefined, "progress-fill local");
      utilFill.style.width = `${Math.max(0, Math.min(100, gpu.utilizationPercentage))}%`;
      utilTrack.append(utilFill);
      utilBox.append(utilRow, utilTrack);
      card.append(utilBox);

      const vramBox = node("div");
      vramBox.style.display = "flex";
      vramBox.style.flexDirection = "column";
      vramBox.style.gap = "2px";

      const vramRow = node("div");
      vramRow.style.display = "flex";
      vramRow.style.justifyContent = "space-between";
      vramRow.style.fontSize = "11.5px";
      const vramLabel = node("span", "VRAM Usage");
      vramLabel.style.color = "var(--text-muted)";
      const vramVal = node("span", `${vramPct}% used `);
      vramVal.style.color = "var(--text-main)";
      vramVal.style.fontWeight = "600";
      const vramSub = node("span", `(${(gpu.vramUsedMb / 1024).toFixed(1)} GB / ${(gpu.vramTotalMb / 1024).toFixed(1)} GB)`);
      vramSub.style.color = "var(--text-subtle)";
      vramSub.style.fontSize = "10.5px";
      vramVal.append(vramSub);
      vramRow.append(vramLabel, vramVal);

      const vramTrack = node("div", undefined, "progress-track");
      vramTrack.style.height = "5px";
      const vramFill = node("div", undefined, "progress-fill local");
      vramFill.style.width = `${Math.max(0, Math.min(100, vramPct))}%`;
      vramTrack.append(vramFill);
      vramBox.append(vramRow, vramTrack);
      card.append(vramBox);

      gpuContainer.append(card);
    });
  }

  const actList = $("token-activity-list");
  if (actList) {
    actList.replaceChildren();
    const baseActivities = Array.isArray(ts.activity) ? ts.activity : [];
    const merged = [...state.recentEvents, ...baseActivities.filter((a) => !state.recentEvents.includes(a))].slice(0, 20);
    const activities = merged.length ? merged : ["브로커에서 활동 기록을 받아오지 못했습니다."];
    for (const act of activities) {
      actList.append(node("li", `• ${act}`));
    }
  }
  if ($("token-last-updated")) {
    const t = state.lastSyncAt ? state.lastSyncAt.toLocaleTimeString() : "—";
    $("token-last-updated").textContent = state.brokerOnline
      ? (state.tokenStatusRefreshing ? `마지막 동기화: ${t} · 갱신 중…` : `마지막 동기화: ${t} · 실시간 연동됨`)
      : `브로커 오프라인 — 마지막 동기화: ${t}`;
  }

  renderHomeActivityRings(ts);
  applyTokenGridLayout();
}

function renderMainAgent() {
  const groups = brandGroups();
  let selectedGroup = groups.find((g) => g.items.some((i) => i.provider === state.mainProvider)) || groups[0];
  if (!selectedGroup) selectedGroup = { key: "antigravity", label: "Antigravity", items: [defaults[0]] };
  const selected = brandRepresentative(selectedGroup);
  state.mainProvider = selected.provider;
  const select = $("main-agent-select");
  if (select) {
    select.replaceChildren();
    for (const group of groups) {
      const rep = brandRepresentative(group);
      const option = node("option", group.items.length > 1 ? `${group.label} (${group.items.map((i) => i.label || i.provider).join(" · ")})` : group.label);
      option.value = rep.provider;
      option.selected = rep.provider === state.mainProvider;
      select.append(option);
    }
  }

  if ($("main-agent-name")) $("main-agent-name").textContent = selectedGroup.label;
  if ($("top-agent-label")) $("top-agent-label").textContent = selectedGroup.label;

  const pill = $("main-agent-status");
  if (pill) {
    const anyAvailable = selectedGroup.items.some((i) => i.available);
    pill.textContent = anyAvailable ? "사용가능" : "확인중";
    pill.className = `status-pill ${anyAvailable ? "available" : "not-installed"}`;
  }

  const endpoint = selected.endpoint || selected.reason || "공식 연결 경로 확인 중";
  if ($("main-agent-detail")) {
    const surfaces = selectedGroup.items.length > 1
      ? ` · 표면: ${selectedGroup.items.map((i) => i.label || i.provider).join(", ")}`
      : "";
    $("main-agent-detail").textContent = `연결 방식: ${safeText(selected.mode)} · 대상 ID: ${selected.provider} · ${endpoint}${surfaces}`;
  }

  if ($("selected-agent-hint")) {
    $("selected-agent-hint").textContent = `현재 메인 대상: ${selectedGroup.label}`;
  }

  const actions = $("main-agent-actions");
  if (actions) {
    actions.replaceChildren();
    if (selectedGroup.key === "chatgpt") {
      actions.append(button("📋 STDIO 경로 복사", "button secondary copy-chatgpt-stdio apple-tactile"));
    } else if (selectedGroup.key !== "claude") {
      const copyJsonButton = node("button", undefined, "button secondary copy-generic-mcp apple-tactile");
      copyJsonButton.type = "button";
      copyJsonButton.setAttribute("aria-label", "MCP 설정 JSON 복사");
      copyJsonButton.title = "MCP 설정 JSON 복사";
      copyJsonButton.append(node("span", "📋 MCP 설정 JSON 복사", "copy-json-full"), node("span", "⧉", "copy-json-short"));
      actions.append(copyJsonButton);
    }
  }
}

function renderHomeStats() {
  const groups = brandGroups();
  const availableCount = groups.filter((g) => g.items.some((c) => c.available)).length;
  const activeTaskCount = state.tasks.filter((task) => !["completed", "failed", "cancelled"].includes(task.status)).length;
  const failedTaskCount = state.tasks.filter((task) => task.status === "failed").length;
  const questionCount = state.hubTodos.filter((todo) => {
    if (todo.status !== "needs_clarification" || !Array.isArray(todo.clarificationAnswers)) return false;
    const answeredIds = new Set(todo.clarificationAnswers.filter((answer) => answer.answer?.trim()).map((answer) => answer.id));
    return (todo.clarificationQuestions || []).some((question) => !question.answer?.trim() && !answeredIds.has(question.id));
  }).length;
  if ($("stat-agents")) $("stat-agents").textContent = `${availableCount} / 5개`;
  if ($("stat-tasks")) $("stat-tasks").textContent = `${activeTaskCount}건`;
  if ($("stat-approvals")) $("stat-approvals").textContent = `${state.approvals.length}건`;
  if ($("home-questions-count")) $("home-questions-count").textContent = `${questionCount}건`;
  if ($("home-failed-count")) $("home-failed-count").textContent = `${failedTaskCount}건`;
}

function renderAgents() {
  const target = $("agent-list");
  if (!target) return;
  target.replaceChildren();
  for (const group of brandGroups()) {
    const anyAvailable = group.items.some((i) => i.available);
    const card = node("article", undefined, "agent-card-item card liquid-card");
    const topRow = node("div", undefined, "agent-heading");
    topRow.append(node("strong", group.label));
    const pill = node("span", anyAvailable ? "사용가능" : "설치X", `status-pill ${anyAvailable ? "available" : "not-installed"}`);
    topRow.append(pill);
    card.append(topRow);

    for (const item of group.items) {
      card.append(node("div", `${item.label || item.provider} — ${item.provider} · ${item.mode || "bridge"}`, "agent-card-meta"));
    }
    const first = group.items[0];
    const desc = node("div", first.model ? `모델: ${first.model}` : safeText(first.reason, "공식 연결 경로"), "agent-card-meta");
    card.append(desc);

    target.append(card);
  }
}

function renderTasks() {
  const taskStatusLabel = { pending: "대기", running: "진행중", completed: "완료", failed: "실패", cancelled: "취소" };
  const taskTarget = $("tasks");
  if (taskTarget) {
    taskTarget.replaceChildren();
    const filteredTasks = state.tasks.filter((t) => {
      const isDone = t.status === "completed" || t.status === "failed" || t.status === "cancelled";
      return state.taskFilter === "completed" ? isDone : !isDone;
    });

    if (!filteredTasks.length) {
      taskTarget.append(node("div", state.taskFilter === "completed" ? "완료된 작업 기록이 없습니다." : "완료되지 않은 작업이 없습니다.", "empty-card"));
    } else {
      for (const item of filteredTasks) {
        const itemCard = node("div", undefined, "card task-card liquid-card");
        const title = String(item.title || item.id || "").trim();
        const goal = String(item.goal || "").trim();
        itemCard.append(node("strong", title));
        if (goal && goal !== title) itemCard.append(node("p", goal));
        const supervisor = item.originProvider
          ? (AGENT_BRAND_LABELS[AGENT_BRANDS[item.originProvider]] || item.originProvider)
          : "-";
        const meta = node("div", `상태: ${taskStatusLabel[item.status] || item.status} · 개정: ${item.revision} · 주관: ${supervisor}`, "muted");
        itemCard.append(meta);
        const actions = node("div", undefined, "task-actions");
        actions.append(
          button("위임", "button secondary delegate apple-tactile", { task: item.id, revision: String(item.revision) }),
          button("취소", "button secondary cancel apple-tactile", { task: item.id, revision: String(item.revision) }),
        );
        itemCard.append(actions);
        taskTarget.append(itemCard);
      }
    }
  }

  const approvalTarget = $("approvals");
  if (approvalTarget) {
    approvalTarget.replaceChildren();
    if (!state.approvals.length) {
      approvalTarget.append(node("div", "승인 대기 중인 요청이 없습니다.", "empty-card"));
    } else {
      for (const item of state.approvals) {
        const appCard = node("div", undefined, "card approval-card liquid-card");
        appCard.append(node("strong", `[${item.action}] ${item.description || item.id}`));
        appCard.append(node("p", `요청자: ${item.requestedBy} · 작업: ${item.taskId}`));
        const actions = node("div", undefined, "task-actions");
        actions.append(button("✓ 승인", "button primary approve apple-tactile", { approval: item.id, revision: String(item.expectedRevision ?? 1) }));
        appCard.append(actions);
        approvalTarget.append(appCard);
      }
    }
  }
}

function aiOpsPreview(session) {
  const summary = session?.review_summary;
  if (!summary) return "";
  const knowledge = Array.isArray(summary.knowledge) ? summary.knowledge : [];
  const candidates = summary.has_mistake
    ? [summary.mistake, summary.prevention, ...knowledge, summary.task_type]
    : [...knowledge, summary.prevention, summary.task_type];
  return candidates.find((value) => typeof value === "string" && value.trim())?.trim() || "";
}

function aiOpsVerdict(session) {
  const summary = session?.review_summary;
  if (!summary) return "감리 정보 없음";
  if (summary.has_mistake) return "문제 발견";
  return summary.should_save ? "참고 사항 기록" : "특이 사항 없음";
}

function aiOpsDetails(session, openKeys) {
  const details = node("details", undefined, "ai-ops-details");
  details.dataset.aiOpsReviewKey = session.session_id;
  details.open = openKeys.has(session.session_id);
  details.append(node("summary", "상세 보기"));
  const content = node("div", undefined, "ai-ops-details-content");
  const summary = session.review_summary;
  if (summary) {
    if (summary.has_mistake && summary.mistake) content.append(node("p", `문제: ${summary.mistake}`, "ai-ops-detail-text"));
    if (!summary.has_mistake) content.append(node("p", "문제 여부: 특이 사항 없음", "ai-ops-detail-text"));
    if (summary.prevention) content.append(node("p", `예방: ${summary.prevention}`, "ai-ops-detail-text"));
    const knowledge = Array.isArray(summary.knowledge) ? summary.knowledge : [];
    knowledge.slice(0, 3).forEach((item, index) => content.append(node("p", `지식 ${index + 1}: ${item}`, "ai-ops-detail-text")));
    if (summary.task_type) content.append(node("p", `작업 유형: ${summary.task_type}`, "ai-ops-detail-meta"));
    if (summary.review_date) content.append(node("p", `감리 날짜: ${summary.review_date}`, "ai-ops-detail-meta"));
  }
  if (session.model) content.append(node("p", `작업 모델: ${Array.isArray(session.model) ? session.model.join(", ") : session.model}`, "ai-ops-detail-meta"));
  if (session.native_id) content.append(node("p", `세션 ID: ${session.native_id}`, "ai-ops-detail-meta"));
  if (session.linked_task_id) content.append(node("p", `연결 작업: ${session.linked_task_id} · ${session.linked_task_status || "상태 미확인"}`, "ai-ops-detail-meta"));
  if (!content.childElementCount) content.append(node("p", "표시할 추가 내용이 없습니다.", "ai-ops-detail-meta"));
  details.append(content);
  return details;
}

function renderAiOpsRecentResults(allSessions) {
  const target = $("ai-ops-recent-results");
  const count = $("ai-ops-recent-count");
  if (!target) return;
  const openKeys = new Set([...target.querySelectorAll("details[data-ai-ops-review-key]")].filter((item) => item.open).map((item) => item.dataset.aiOpsReviewKey));
  const reviewed = allSessions.filter((session) => session.audit_status === "reviewed")
    .sort((a, b) => {
      const dateA = Date.parse(a.review_summary?.review_date || a.last_activity_at || a.started_at || "") || 0;
      const dateB = Date.parse(b.review_summary?.review_date || b.last_activity_at || b.started_at || "") || 0;
      const activityA = Date.parse(a.last_activity_at || a.started_at || "") || 0;
      const activityB = Date.parse(b.last_activity_at || b.started_at || "") || 0;
      return dateB - dateA || activityB - activityA;
    }).slice(0, 3);
  if (count) count.textContent = `검토 결과 ${reviewed.length}건`;
  const renderKey = JSON.stringify({ error: state.aiOpsRecentError, reviewed: reviewed.map((session) => ({
    session_id: session.session_id, tool: session.tool, project_name: session.project_name,
    model: session.model, review_summary: session.review_summary,
  })) });
  if (target.dataset.renderKey === renderKey) return;
  target.dataset.renderKey = renderKey;
  target.replaceChildren();
  if (state.aiOpsRecentError) {
    target.append(node("p", `전체 워크스페이스 감리 결과를 불러오지 못했습니다. ${state.aiOpsRecentError}`, "ai-ops-recent-empty api-read-state"));
    return;
  }
  if (!reviewed.length) {
    target.append(node("p", "아직 저장된 감리 결과가 없습니다.", "ai-ops-recent-empty muted"));
    return;
  }
  for (const session of reviewed) {
    const item = node("article", undefined, "ai-ops-recent-item");
    const heading = node("div", undefined, "ai-ops-recent-item-heading");
    heading.append(node("strong", session.project_name || session.tool || "AI session", "ai-ops-recent-project"));
    heading.append(node("span", aiOpsVerdict(session), `ai-ops-verdict ${session.review_summary?.has_mistake ? "has-issue" : "no-issue"}`));
    item.append(heading);
    if (session.project_name && session.tool) item.append(node("p", session.tool, "ai-ops-recent-tool muted"));
    const preview = aiOpsPreview(session);
    if (preview) item.append(node("p", preview, "ai-ops-recent-preview"));
    else if (!session.review_summary?.has_mistake) item.append(node("p", "특이 사항 없음", "ai-ops-recent-preview"));
    item.append(aiOpsDetails(session, openKeys));
    target.append(item);
  }
}

function renderAiOpsSessions() {
  const target = $("ai-ops-sessions");
  const count = $("ai-ops-sessions-count");
  const allSessions = Array.isArray(state.aiOpsSessions) ? state.aiOpsSessions : [];
  renderAiOpsRecentResults(Array.isArray(state.aiOpsRecentSessions) ? state.aiOpsRecentSessions : []);
  if (!target) return;
  const openKeys = new Set([...target.querySelectorAll("details[data-ai-ops-review-key]")].filter((item) => item.open).map((item) => item.dataset.aiOpsReviewKey));
  const sessions = allSessions.filter((session) => state.taskFilter === "completed"
    ? session.audit_status === "reviewed"
    : session.audit_status !== "reviewed");
  if (count) {
    const unconfirmedCount = sessions.filter((item) => item.audit_status === "termination_unconfirmed").length;
    count.textContent = state.taskFilter === "completed"
      ? `감리 완료 ${sessions.length}건`
      : `감리 대기·진행 ${sessions.length}건${unconfirmedCount ? ` · 종료 미확인 ${unconfirmedCount}건 포함` : ""}`;
    count.className = `status-pill ${sessions.some((item) => item.audit_eligible) ? "waiting" : "available"}`;
  }
  const activeFilter = $("filter-tasks-active");
  const completedFilter = $("filter-tasks-completed");
  if (activeFilter) activeFilter.setAttribute("aria-pressed", String(state.taskFilter !== "completed"));
  if (completedFilter) completedFilter.setAttribute("aria-pressed", String(state.taskFilter === "completed"));
  const filterSummary = $("task-filter-summary");
  if (filterSummary) {
    const visibleTasks = state.tasks.filter((item) => {
      const done = item.status === "completed" || item.status === "failed" || item.status === "cancelled";
      return state.taskFilter === "completed" ? done : !done;
    }).length;
    const summaryText = `${state.taskFilter === "completed" ? "완료·기록" : "진행·대기"}: 작업 ${visibleTasks}건 · AI 세션 ${sessions.length}건`;
    if (filterSummary.textContent !== summaryText) filterSummary.textContent = summaryText;
  }
  target.replaceChildren();
  if (state.aiOpsError) {
    target.append(node("div", `AI 세션 상태 조회 실패: ${state.aiOpsError}`, "empty-card api-read-state"));
    return;
  }
  if (!sessions.length) {
    target.append(node("div", state.taskFilter === "completed" ? "검토가 완료된 AI 세션이 없습니다." : "진행 중이거나 대기 중인 AI 세션이 없습니다.", "empty-card"));
    return;
  }
  const statusLabels = {
    termination_unconfirmed: "종료 미확인",
    terminal_time_unknown: "종료 시각 미확인",
    waiting_terminal_grace: "종료 확인 · 감리 대기",
    review_pending: "감리 대기열",
    reviewed: "감리 완료",
    broker_running: "브로커 작업 실행 중",
    broker_approval_waiting: "브로커 승인 대기",
    broker_not_terminal: "브로커 종료 대기",
    broker_terminal_awaiting_audit: "브로커 종료 · 감리 대기",
    requires_fresh_terminal: "새 종료 증거 필요",
  };
  for (const session of sessions) {
    const card = node("article", undefined, "card task-card liquid-card ai-ops-session-card");
    const heading = node("div", undefined, "ai-ops-session-heading");
    heading.append(node("strong", session.project_name || session.tool || "AI session", "ai-ops-session-project"));
    heading.append(node("span", statusLabels[session.audit_status] || "상태 미확인", "status-pill waiting"));
    card.append(heading);
    if (session.project_name && session.tool) card.append(node("p", session.tool, "muted ai-ops-session-tool"));
    if (session.review_summary) {
      card.append(node("p", aiOpsVerdict(session), `ai-ops-session-verdict ${session.review_summary.has_mistake ? "has-issue" : "no-issue"}`));
      const preview = aiOpsPreview(session);
      if (preview) card.append(node("p", preview, "ai-ops-session-preview"));
    }
    if (session.last_activity_at) card.append(node("p", `최근 활동: ${session.last_activity_at}`, "muted ai-ops-wrap"));
    card.append(aiOpsDetails(session, openKeys));
    target.append(card);
  }
}

function renderRuns(runsData) {
  const listTarget = $("runs-timeline-list");
  const countBadge = $("runs-active-count");
  if (!listTarget) return;

  const readState = classifyCollectionResponse({ response: runsData?.response, error: runsData?.error, key: "runs" });
  const runs = Array.isArray(runsData?.response?.runs) ? runsData.response.runs : [];
  const activeCount = runsData?.response?.activeCount || 0;
  if (countBadge) {
    countBadge.textContent = `${activeCount}개 실행중`;
    countBadge.className = `status-pill ${activeCount > 0 ? "unlinked" : "available"}`;
  }

  listTarget.replaceChildren();
  if (["unsupported", "unavailable", "unselected"].includes(readState.kind)) {
    const message = readState.kind === "unsupported"
      ? "현재 브로커가 실행 기록 API를 지원하지 않습니다."
      : readState.kind === "unselected"
        ? "워크스페이스가 지정되면 실행 기록이 표시됩니다."
        : `실행 기록을 불러오지 못했습니다. ${readState.message}`.trim();
    listTarget.append(node("div", message, "empty-card api-read-state"));
    return;
  }
  if (readState.kind === "partial") {
    listTarget.append(node("div", `일부 실행 기록을 읽지 못했습니다: ${readState.message}`, "api-read-warning"));
  }
  if (!runs.length) {
    listTarget.append(node("div", "기록된 워크스페이스 에이전트 실행이 없습니다.", "empty-card"));
    return;
  }

  for (const run of runs.slice(0, 15)) {
    const itemCard = node("div", undefined, "card task-card liquid-card");
    const topRow = node("div", undefined, "agent-heading");
    topRow.append(node("strong", run.title || run.id));
    const runStatusMeta = {
      running: { text: "진행중", cls: "unlinked" },
      completed: { text: "완료", cls: "available" },
      failed: { text: "실패", cls: "not-installed" },
      pending: { text: "대기", cls: "waiting" },
      cancelled: { text: "취소", cls: "waiting" },
    }[run.status] || { text: run.status, cls: "waiting" };
    topRow.append(node("span", runStatusMeta.text, `status-pill ${runStatusMeta.cls}`));
    itemCard.append(topRow);

    const metaParts = [
      run.model ? `모델: ${run.model}` : undefined,
      run.taskScale ? `규모: ${run.taskScale}` : undefined,
      run.elapsedSeconds !== undefined ? `소요: ${run.elapsedSeconds.toFixed(1)}초` : undefined,
      run.tokensUsed !== undefined ? `토큰: ${run.tokensUsed.toLocaleString()}개` : undefined,
      run.exitCode !== undefined ? `종료코드: ${run.exitCode}` : undefined,
    ].filter(Boolean);

    if (metaParts.length) {
      itemCard.append(node("p", metaParts.join(" · "), "muted"));
    }

    if (Array.isArray(run.artifacts) && run.artifacts.length) {
      const artRow = node("div", undefined, "agent-card-meta");
      artRow.append(node("span", `산출물 (${run.artifacts.length}개): `));
      run.artifacts.forEach((art) => {
        const link = node("span", art.path, "code-box");
        link.style.display = "inline-block";
        link.style.margin = "2px 4px";
        link.style.fontSize = "11px";
        artRow.append(link);
      });
      itemCard.append(artRow);
    }

    listTarget.append(itemCard);
  }
}

function renderLocalLlmMetrics(metricsData) {
  const tbody = $("local-metrics-tbody");
  const summary = $("local-metrics-summary");
  if (!tbody) return;

  const readState = classifyCollectionResponse({ response: metricsData?.response, error: metricsData?.error, key: "metrics" });
  const metrics = Array.isArray(metricsData?.response?.metrics) ? metricsData.response.metrics : [];
  if (summary) {
    summary.textContent = readState.kind === "empty" || readState.kind === "available" || readState.kind === "partial"
      ? `총 ${metrics.length}건 기록${readState.kind === "partial" ? " · 일부 오류" : ""}`
      : readState.kind === "unsupported" ? "지원되지 않음" : readState.kind === "unselected" ? "워크스페이스 미선택" : "조회 실패";
  }

  tbody.replaceChildren();
  if (["unsupported", "unavailable", "unselected"].includes(readState.kind)) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 8;
    td.className = "api-read-state";
    td.textContent = readState.kind === "unsupported"
      ? "현재 브로커가 로컬 LLM 지표 API를 지원하지 않습니다."
      : readState.kind === "unselected"
        ? "워크스페이스가 지정되면 로컬 LLM 지표가 표시됩니다."
        : `로컬 LLM 지표를 불러오지 못했습니다. ${readState.message}`.trim();
    tr.append(td);
    tbody.append(tr);
    return;
  }
  if (readState.kind === "partial") {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 8;
    td.className = "api-read-warning";
    td.textContent = `일부 지표를 읽지 못했습니다: ${readState.message}`;
    tr.append(td);
    tbody.append(tr);
  }
  if (!metrics.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 7;
    td.style.padding = "12px";
    td.style.textAlign = "center";
    td.style.color = "var(--text-subtle)";
    td.textContent = "기록된 로컬 LLM 실행 데이터가 없습니다.";
    tr.append(td);
    tbody.append(tr);
    return;
  }

  for (const m of metrics.slice(-10).reverse()) {
    const tr = document.createElement("tr");
    tr.style.borderBottom = "1px solid var(--glass-border-subtle)";
    const statusColor = m.success ? "var(--accent-emerald)" : "var(--accent-rose)";
    const statusText = m.success ? "성공" : "실패";
    const timeStr = m.timestamp ? m.timestamp.split("T")[1]?.slice(0, 8) || m.timestamp : "-";

    const tdTime = document.createElement("td");
    tdTime.style.padding = "6px 8px";
    tdTime.style.color = "var(--text-muted)";
    tdTime.textContent = timeStr;

    const tdTitle = document.createElement("td");
    tdTitle.style.padding = "6px 8px";
    tdTitle.style.fontWeight = "600";
    tdTitle.style.color = "var(--text-main)";
    tdTitle.textContent = m.taskTitle || "-";

    const tdModel = document.createElement("td");
    tdModel.style.padding = "6px 8px";
    tdModel.style.color = "var(--accent-amber)";
    tdModel.textContent = m.model || "qwen3.8:27b";

    const tdScale = document.createElement("td");
    tdScale.style.padding = "6px 8px";
    tdScale.style.color = "var(--text-muted)";
    tdScale.textContent = m.taskScale || "-";

    const tdElapsed = document.createElement("td");
    tdElapsed.style.padding = "6px 8px";
    tdElapsed.style.color = "var(--text-main)";
    tdElapsed.textContent = m.actualElapsedSeconds ? `${m.actualElapsedSeconds.toFixed(1)}초` : "-";

    const tdTokens = document.createElement("td");
    tdTokens.style.padding = "6px 8px";
    tdTokens.style.color = "var(--text-main)";
    tdTokens.textContent = m.totalTokens ? m.totalTokens.toLocaleString() : "-";

    const tdSpeed = document.createElement("td");
    tdSpeed.style.padding = "6px 8px";
    tdSpeed.style.color = "var(--accent-amber-light)";
    tdSpeed.textContent = m.tokensPerSecond ? `${m.tokensPerSecond.toFixed(1)} t/s` : "-";

    const tdStatus = document.createElement("td");
    tdStatus.style.padding = "6px 8px";
    tdStatus.style.fontWeight = "600";
    tdStatus.style.color = statusColor;
    tdStatus.textContent = statusText;

    tr.append(tdTime, tdTitle, tdModel, tdScale, tdElapsed, tdTokens, tdSpeed, tdStatus);
    tbody.append(tr);
  }
}

function safeInjectHtml(container, html) {
  if (!container) return;
  const doc = new DOMParser().parseFromString(html, "text/html");
  container.replaceChildren(...Array.from(doc.body.childNodes));
}

function renderHubEcosystem() {
  const container = $("hub-ecosystem-container");
  if (!container) return;
  if (state.hubEcosystem) {
    safeInjectHtml(container, renderEcosystemMatrixHtml(state.hubEcosystem));
    const pill = $("ecosystem-summary-pill");
    if (pill) {
      const readyCount = (state.hubEcosystem.connectors || []).filter((c) => c.state === "ready").length;
      pill.textContent = `${readyCount}개 준비됨`;
      pill.className = `status-pill ${readyCount > 0 ? "status-ok" : "waiting"}`;
    }
  } else {
    container.replaceChildren(node("div", state.hubError ? `생태계 진단 대기: ${state.hubError}` : "커넥터 상태를 진단하는 중…", "empty-card"));
  }
}

function renderHubTodos() {
  const hosts = [$("hub-tasks-todo-items-host")].filter(Boolean);
  if (!hosts.length) return;
  const filteredTodos = state.hubTodos.filter((t) => {
    const isCompleted = t.status === "completed" || t.status === "done";
    return state.taskFilter === "completed" ? isCompleted : !isCompleted;
  });
  const followups = filteredTodos.filter((todo) => Array.isArray(todo.clarificationAnswers));
  const legacyTodos = filteredTodos.filter((todo) => !Array.isArray(todo.clarificationAnswers));
  const followupPriority = { needs_clarification: 0, analysis_pending: 1, ready: 2 };
  followups.sort((a, b) => (followupPriority[a.status] ?? 3) - (followupPriority[b.status] ?? 3));
  const html = !filteredTodos.length
    ? renderHubTodoListHtml([])
    : `${followups.length ? renderHubTodoListHtml(followups) : ""}${legacyTodos.length
      ? `<details class="hub-legacy-todos"><summary>기존 항목 <span>${legacyTodos.length}</span></summary>${renderHubTodoListHtml(legacyTodos)}</details>`
      : ""}`;
  for (const host of hosts) {
    const legacyWasOpen = host.querySelector(".hub-legacy-todos")?.open || false;
    safeInjectHtml(host, html);
    const legacyDisclosure = host.querySelector(".hub-legacy-todos");
    if (legacyDisclosure) legacyDisclosure.open = legacyWasOpen;
  }
}

function renderHubPlaybooks() {
  const container = $("hub-playbooks-host");
  if (!container) return;
  safeInjectHtml(container, renderPlaybooksHtml(state.hubPlaybooks));
}

function renderHubSettings() {
  if (!state.hubConfig) return;
  if ($("setting-vault-path") && document.activeElement !== $("setting-vault-path")) {
    $("setting-vault-path").value = state.hubConfig.customVaultPath || "";
  }
  if ($("setting-todo-path") && document.activeElement !== $("setting-todo-path")) {
    $("setting-todo-path").value = state.hubConfig.customTodoFilePath || "";
  }
  if ($("setting-todo-auto-sync")) {
    $("setting-todo-auto-sync").checked = state.hubConfig.autoSyncMarkdown !== false;
  }
}

function openIntegrationModal() {
  const modal = $("integration-modal");
  if (!modal) return;
  modal.classList.remove("hidden");
  renderIntegrationModalConnectors();
}

function closeIntegrationModal() {
  const modal = $("integration-modal");
  if (modal) modal.classList.add("hidden");
}

function renderIntegrationModalConnectors() {
  const grid = $("integration-connectors-grid");
  if (!grid) return;
  grid.replaceChildren();

  const connectors = state.hubOverview?.ecosystem?.connectors || state.hubEcosystem?.connectors || [
    { id: "openclaw", label: "OpenClaw (Discord/Telegram Bridge)", state: "ready", protocol: "acp", details: "ACP 127.0.0.1:37241" },
    { id: "hermes-agent", label: "Hermes Agent (NousResearch)", state: "ready", protocol: "openai-v1", details: "Reasoning harness" },
    { id: "opencodex", label: "OpenCodex (Writer-Critic Harness)", state: "ready", protocol: "cli", details: "Codex CLI" },
    { id: "obsidian-local-rest-api", label: "Obsidian Local REST API", state: "ready", protocol: "rest", details: "Todo.md & Knowledge Vault" },
    { id: "docling", label: "Docling / MinerU (OCR Ingestion)", state: "ready", protocol: "cli", details: "Multimodal OCR pipeline" },
    { id: "ollama", label: "Ollama (RTX 3090)", state: "ready", protocol: "rest", details: "Port 11434 local inference" },
  ];

  for (const c of connectors) {
    const card = node("div", undefined, "connector-sheet-card");
    const top = node("div", undefined, "connector-card-top");
    top.append(
      node("span", c.label || c.id, "connector-card-name"),
      node("span", c.state === "ready" ? "연결됨" : "대기", `status-pill ${c.state === "ready" ? "available" : "waiting"}`)
    );
    card.append(top);
    if (c.details) {
      card.append(node("p", c.details, "connector-card-desc"));
    }
    card.append(node("span", `Protocol: ${c.protocol || "Standard"}`, "connector-card-proto"));
    grid.append(card);
  }
}

function openClarificationModal(todoId) {
  state.activeClarificationTodoId = todoId;
  const modal = $("clarification-modal");
  if (!modal) return;
  const todo = state.hubTodos.find((t) => t.id === todoId);

  if ($("clarification-todo-title")) {
    $("clarification-todo-title").textContent = todo ? `[${todo.title || todo.id}]` : "";
  }

  const container = $("clarification-questions-container");
  if (container) {
    container.replaceChildren();
    const answersById = new Map((todo?.clarificationAnswers || []).map((answer) => [answer.id, answer]));
    const questions = Array.isArray(todo?.clarificationQuestions) ? todo.clarificationQuestions : [];

    if (!questions.length) {
      container.append(node("p", "추가 질문이 없습니다.", "muted"));
    }
    for (const q of questions) {
      const savedAnswer = q.answer?.trim() || answersById.get(q.id)?.answer?.trim() || "";
      const qBlock = node("div", undefined, "clarify-q-block");
      qBlock.append(node("span", q.question, "clarify-q-title"));
      if (Array.isArray(q.options) && q.options.length) {
        const chips = node("div", undefined, "clarify-options-grid");
        for (const opt of q.options) {
          const chip = savedAnswer
            ? node("span", opt, "clarify-opt-chip")
            : button(opt, "clarify-opt-chip apple-tactile");
          if (!savedAnswer) {
            chip.type = "button";
            chip.onclick = () => {
              const input = qBlock.querySelector("input.clarify-answer-input");
              if (!input) return;
              input.value = opt;
              chips.querySelectorAll(".clarify-opt-chip").forEach((item) => item.classList.remove("active"));
              chip.classList.add("active");
            };
          }
          chips.append(chip);
        }
        qBlock.append(chips);
      }
      if (savedAnswer) {
        qBlock.append(node("p", `답변: ${savedAnswer}`, "clarify-saved-answer"));
      } else {
        const input = node("input", undefined, "clarify-answer-input");
        input.type = "text";
        input.placeholder = "답변 입력";
        input.dataset.questionId = q.id;
        qBlock.append(input);
      }
      container.append(qBlock);
    }
  }
  if ($("btn-submit-clarification")) $("btn-submit-clarification").disabled = !todo || !(todo.clarificationQuestions || []).some((question) => {
    const answer = (todo.clarificationAnswers || []).find((item) => item.id === question.id && item.answer?.trim());
    return !question.answer?.trim() && !answer;
  });

  modal.classList.remove("hidden");
}

function closeClarificationModal() {
  const modal = $("clarification-modal");
  if (modal) modal.classList.add("hidden");
  state.activeClarificationTodoId = null;
}

async function refreshHub({ force = false } = {}) {
  try {
    const overview = await api(`/v1/hub/overview${force ? "?refresh=1" : ""}`);
    if (overview && overview.schemaVersion === 1) {
      state.hubOverview = overview;
      state.hubConfig = overview.config;
      state.hubEcosystem = overview.ecosystem;
      state.hubTodos = overview.todos || [];
      state.hubPlaybooks = overview.playbooks || [];
      state.hubError = null;
    }
  } catch (error) {
    state.hubError = error.message;
  }
  renderHubEcosystem();
  renderHubTodos();
  renderHubPlaybooks();
  renderHubSettings();
}

function recordRecentEvent(text) {
  if (!text) return;
  const stamp = new Date().toLocaleTimeString();
  const entry = `[${stamp}] ${text}`;
  state.recentEvents = [entry, ...state.recentEvents.filter((item) => item !== entry)].slice(0, 15);
}

async function refreshLogs() {
  try {
    const res = await api("/v1/logs?lines=160");
    if ($("log-path")) $("log-path").textContent = `로그 경로: ${res.path || "%LOCALAPPDATA%\\IntegratedPower\\state\\broker.log"}`;
    if ($("log-lines")) $("log-lines").textContent = Array.isArray(res.lines) && res.lines.length ? res.lines.join("\n") : "기록된 브로커 로그가 없습니다.";
  } catch (error) {
    if ($("log-lines")) $("log-lines").textContent = `로그 조회 실패: ${error.message}`;
  }
}

function renderAutoStartTarget(res) {
  const targetEl = $("setting-autostart-target");
  if (!targetEl) return;
  if (!res || !res.enabled) {
    targetEl.textContent = "";
    targetEl.hidden = true;
    return;
  }
  const kindLabel = res.targetKind === "tauri"
    ? "Tauri 관제 센터 앱"
    : res.targetKind === "broker"
      ? "백그라운드 브로커 (Node)"
      : (res.targetKind || "시스템 시작 프로그램");
  targetEl.textContent = res.targetPath
    ? `등록 대상: ${kindLabel} (${res.targetPath})`
    : `등록 대상: ${kindLabel}`;
  targetEl.hidden = false;
}

async function refreshAutoStart() {
  try {
    const res = await api("/v1/system/autostart");
    state.autoStartEnabled = Boolean(res.enabled);
    const toggle = $("setting-autostart-toggle");
    if (toggle) toggle.checked = state.autoStartEnabled;
    renderAutoStartTarget(res);
  } catch {
    // ignore
  }
}

const TOKEN_STATUS_CACHE_KEY = "ip_cached_token_status";
const TOKEN_STATUS_CACHE_MAX_AGE_MS = 30 * 60 * 1000;

function hasUsableTokenStatusSnapshot(ts) {
  if (!ts || typeof ts !== "object") return false;
  const keys = [
    "antigravityPercentage",
    "antigravityWeeklyPercentage",
    "argonPercentage",
    "argonWeeklyPercentage",
    "opusPercentage",
    "opusWeeklyPercentage",
    "codexPercentage",
    "codexWeeklyPercentage",
  ];
  if (keys.some((k) => typeof ts[k] === "number" && Number.isFinite(ts[k]))) return true;
  if (ts.accounts && typeof ts.accounts === "object" && !Array.isArray(ts.accounts)) {
    return Object.values(ts.accounts).some((acc) => acc && typeof acc === "object" && keys.some((k) => typeof acc[k] === "number" && Number.isFinite(acc[k])));
  }
  return false;
}

function loadCachedTokenStatusSnapshot() {
  try {
    const raw = localStorage.getItem(TOKEN_STATUS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const savedAt = Number(parsed.savedAt);
    if (!Number.isFinite(savedAt) || Date.now() - savedAt > TOKEN_STATUS_CACHE_MAX_AGE_MS) return null;
    if (!hasUsableTokenStatusSnapshot(parsed.tokenStatus)) return null;
    const measuredAt = Date.parse(parsed.tokenStatus.lastSync || "");
    return {
      tokenStatus: parsed.tokenStatus,
      lastSyncAt: Number.isFinite(measuredAt) && measuredAt > 0 ? new Date(measuredAt) : new Date(savedAt),
    };
  } catch {
    return null;
  }
}

function saveCachedTokenStatusSnapshot(ts) {
  if (!hasUsableTokenStatusSnapshot(ts)) return;
  try {
    localStorage.setItem(TOKEN_STATUS_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), tokenStatus: ts }));
  } catch {
    // ignore storage quota errors
  }
}

let refreshSeq = 0;
let refreshInFlight = false;
let refreshQueuedForce = null;

async function refresh({ force = false } = {}) {
  // Overlapping polls (5s timer vs slow broker) used to let an older response
  // overwrite a newer one. Run one at a time; remember a pending request.
  if (refreshInFlight) {
    refreshQueuedForce = Boolean(refreshQueuedForce) || force;
    return;
  }
  refreshInFlight = true;
  const mySeq = ++refreshSeq;
  if (force && hasUsableTokenStatusSnapshot(state.tokenStatus)) {
    state.tokenStatusRefreshing = true;
    const lastUpdatedEl = $("token-last-updated");
    if (lastUpdatedEl && state.brokerOnline) {
      const t = state.lastSyncAt ? state.lastSyncAt.toLocaleTimeString() : "—";
      lastUpdatedEl.textContent = `마지막 동기화: ${t} · 갱신 중…`;
    }
  }
  try {
    await refreshOnce({ force, seq: mySeq });
  } finally {
    refreshInFlight = false;
    if (refreshQueuedForce !== null && mySeq === refreshSeq) {
      const queuedForce = refreshQueuedForce;
      refreshQueuedForce = null;
      void refresh({ force: queuedForce });
    }
  }
}

function applyTokenStatusResult(tokenRes) {
  if (tokenRes && tokenRes.tokenStatus) {
    state.previousTokenStatus = state.tokenStatus;
    state.tokenStatus = tokenRes.tokenStatus;
    state.tokenStatusError = "";
    state.tokenStatusRefreshing = Boolean(tokenRes.refreshing || tokenRes.tokenStatus.refreshing);
    const measuredAt = Date.parse(tokenRes.tokenStatus.lastSync || "");
    state.lastSyncAt = Number.isFinite(measuredAt) && measuredAt > 0 ? new Date(measuredAt) : null;
    saveCachedTokenStatusSnapshot(tokenRes.tokenStatus);
    return true;
  }
  const err = tokenRes?.error;
  const isHttpError = typeof err?.status === "number" && err.status >= 400;
  const isTimeoutError = !isHttpError && (err?.name === "AbortError" || /abort|timeout/i.test(err?.message || ""));
  if (isTimeoutError && hasUsableTokenStatusSnapshot(state.tokenStatus)) {
    state.tokenStatusRefreshing = true;
    state.tokenStatusError = "";
    return false;
  }
  state.previousTokenStatus = state.tokenStatus;
  state.tokenStatus = null;
  state.tokenStatusRefreshing = false;
  state.tokenStatusError = err?.message || "쿼터 측정 소스가 응답하지 않았습니다.";
  state.lastSyncAt = null;
  return false;
}

async function refreshOnce({ force = false, seq = refreshSeq } = {}) {
  try {
    state.brokerHealth = await api("/health");
    setConnection("online", `브로커 정상 (${BROKER_PORT})`);
    if ($("status")) $("status").textContent = `브로커 정상 가동 중 (127.0.0.1:${BROKER_PORT})`;

    const tokenPath = force ? "/v1/tokens/status?force=1" : "/v1/tokens/status";
    const runsUrl = workspaceReadUrl("/v1/runs");
    const metricsUrl = workspaceReadUrl("/v1/metrics/local-llm");
    const aiOpsUrl = workspaceReadUrl("/v1/ai-ops/sessions");
    const aiOpsRecentPromise = api("/v1/ai-ops/sessions").catch((error) => ({ ok: false, sessions: [], errors: [error.message || String(error)] }));
    const unselected = () => ({ error: Object.assign(new Error("워크스페이스를 선택하거나 경로를 입력하세요."), { kind: "unselected" }) });
    let tokenApplied = false;
    const tokenPromise = api(tokenPath, { timeout: 25000 })
      .then((response) => ({ ...response, error: undefined }))
      .catch((error) => ({ tokenStatus: null, error }))
      .then((res) => {
        if (seq === refreshSeq && !tokenApplied) {
          tokenApplied = true;
          applyTokenStatusResult(res);
          renderTokens();
        }
        return res;
      });
    const [capRes, taskRes, appRes, tokenRes, runsRes, metricsRes, workspacesRes, settingsRes, hubRes, aiOpsRes, aiOpsRecentRes] = await Promise.all([
      api("/v1/capabilities").catch(() => ({ capabilities: [] })),
      api("/v1/tasks").catch(() => ({ tasks: [] })),
      api("/v1/approvals").catch(() => ({ approvals: [] })),
      tokenPromise,
      runsUrl ? api(runsUrl).then((response) => ({ response })).catch((error) => ({ error })) : Promise.resolve(unselected()),
      metricsUrl ? api(metricsUrl).then((response) => ({ response })).catch((error) => ({ error })) : Promise.resolve(unselected()),
      api("/v1/workspaces").catch(() => ({ workspaces: [] })),
      api("/v1/settings/quota").catch((error) => ({ ok: false, error })),
      api(force ? "/v1/hub/overview?refresh=1" : "/v1/hub/overview").catch((error) => ({ ok: false, error })),
      aiOpsUrl
        ? api(aiOpsUrl).catch((error) => ({ ok: false, sessions: [], errors: [error.message || String(error)] }))
        : aiOpsRecentPromise,
      aiOpsRecentPromise,
    ]);

    if (Array.isArray(capRes.capabilities)) state.capabilities = capRes.capabilities;
    if (Array.isArray(taskRes.tasks)) state.tasks = taskRes.tasks;
    if (Array.isArray(appRes.approvals)) state.approvals = appRes.approvals;
    state.aiOpsSessions = aiOpsRes?.ok && Array.isArray(aiOpsRes.sessions) ? aiOpsRes.sessions : [];
    state.aiOpsError = aiOpsRes?.ok === false ? (aiOpsRes.errors?.[0] || aiOpsRes.error?.message || "AI Ops status unavailable.") : "";
    state.aiOpsRecentSessions = aiOpsRecentRes?.ok && Array.isArray(aiOpsRecentRes.sessions) ? aiOpsRecentRes.sessions : [];
    state.aiOpsRecentError = aiOpsRecentRes?.ok === false ? (aiOpsRecentRes.errors?.[0] || aiOpsRecentRes.error?.message || "AI Ops recent reviews unavailable.") : "";
    state.workspaces = Array.isArray(workspacesRes.workspaces) ? workspacesRes.workspaces : [];
    renderWorkspaceChoices();
    if (settingsRes?.ok) applyQuotaSettingsEnvelope(settingsRes);

    if (hubRes && !hubRes.error && hubRes.schemaVersion === 1) {
      state.hubOverview = hubRes;
      state.hubConfig = hubRes.config;
      state.hubEcosystem = hubRes.ecosystem;
      state.hubTodos = hubRes.todos || [];
      state.hubPlaybooks = hubRes.playbooks || [];
      state.hubError = null;
    } else if (hubRes?.error) {
      state.hubError = hubRes.error.message || String(hubRes.error);
    }

    if (!tokenApplied) {
      tokenApplied = true;
      applyTokenStatusResult(tokenRes);
    }
    if (tokenRes && tokenRes.tokenStatus) {
      if (state.brokerHealth?.capabilities?.includes("quota.notifications.claim")) {
        try {
          const claim = await api("/v1/notifications/quota-refill", { method: "POST", body: JSON.stringify({}) });
          if (claim.ok && Array.isArray(claim.notifications) && claim.notifications.length) {
            playFullChime();
            for (const item of claim.notifications) {
              showToast(`⚡ [100% 완충] ${item.message || item.title || item.window || item.model || item.id}`);
              sendDesktopNotification("⚡ [Integrated Power] 100% 충전 완료", item.message || item.title || item.model || item.window || "쿼터가 100% 충전되었습니다.");
            }
          }
        } catch (error) {
          if (!state.quotaNotificationClaimWarningShown) {
            state.quotaNotificationClaimWarningShown = true;
            showToast(`쿼터 알림 확인 실패: ${error.message}`, true);
          }
        }
      } else {
        checkTokenFullNotification(state.previousTokenStatus, state.tokenStatus);
      }
      if (state.brokerHealth?.capabilities?.includes("quota.prewarm.notifications")) {
        try {
          const prewarmClaim = await api("/v1/notifications/prewarm?consumer=ipcc", { method: "POST", body: JSON.stringify({}) });
          if (prewarmClaim.ok && Array.isArray(prewarmClaim.notifications) && prewarmClaim.notifications.length) {
            const now = Date.now();
            const recentManual2500 = (now - (state.lastManualPrewarmAt || 0)) < 2500;
            const recentManual3000 = (now - (state.lastManualPrewarmAt || 0)) < 3000;
            for (const item of prewarmClaim.notifications) {
              if (!item || !item.id) continue;
              if (state.seenPrewarmNotificationIds.has(item.id)) continue;
              state.seenPrewarmNotificationIds.add(item.id);
              if (state.seenPrewarmNotificationIds.size > 200) {
                const oldest = state.seenPrewarmNotificationIds.values().next().value;
                if (oldest) state.seenPrewarmNotificationIds.delete(oldest);
              }

              const msg = item.message || item.title || (typeof item === "string" ? item : `프리웜: ${item.model || item.target || "모델"}`);
              const windowLabel = item.window === "weekly" ? "주간 (168h)" : item.window === "5h" ? "5시간" : "";
              const windowNotificationLabel = windowLabel ? `${windowLabel} ` : "";
              const windowPrefix = windowLabel && !/^\[(?:5-hour|Weekly \(168h\))\]/.test(msg) ? `${windowLabel} ` : "";
              recordRecentEvent(msg);
              if (item.status === "verified" || item.timerConfirmed === true) {
                showToast(`✅ [${windowPrefix}Pre-warm 확인] ${msg}`, false);
                sendDesktopNotification(`✅ [Integrated Power] ${windowNotificationLabel}프리웜 타이머 시작 확인`, msg);
              } else if (item.status === "unconfirmed") {
                showToast(`⚠️ [${windowPrefix}Pre-warm 미확인] ${msg}`, true);
                sendDesktopNotification(`⚠️ [Integrated Power] ${windowNotificationLabel}프리웜 미확인`, msg);
              } else if (item.status === "failed" || item.level === "error") {
                if (!recentManual2500) {
                  showToast(`⚠️ [${windowPrefix}Pre-warm 실패] ${msg}`, true);
                  sendDesktopNotification(`⚠️ [Integrated Power] ${windowNotificationLabel}프리웜 실패`, msg);
                }
              } else if (item.status === "skipped" || item.level === "warn") {
                if (!recentManual2500) {
                  showToast(`ℹ️ [${windowPrefix}Pre-warm 건너뜀] ${msg}`, false);
                }
              } else if (item.status === "dispatched") {
                if (!recentManual3000) {
                  showToast(`⚡ [${windowPrefix}Pre-warm 실행] ${msg}`, false);
                }
              } else {
                showToast(`⚡ [${windowPrefix}Pre-warm] ${msg}`, false);
              }
            }
            if (logsSectionActive()) void refreshLogs();
          }
        } catch (error) {
          if (!state.prewarmNotificationClaimWarningShown) {
            state.prewarmNotificationClaimWarningShown = true;
            showToast(`프리웜 알림 확인 실패: ${error.message}`, true);
          }
        }
      }
    }

    renderTokens();
    renderMainAgent();
    renderHomeStats();
    renderAgents();
    renderTasks();
    renderAiOpsSessions();
    renderRuns(runsRes);
    renderLocalLlmMetrics(metricsRes);
    renderHubEcosystem();
    renderHubTodos();
    renderHubPlaybooks();
    renderHubSettings();
    if (logsSectionActive()) void refreshLogs();
  } catch (error) {
    state.previousTokenStatus = state.tokenStatus;
    state.tokenStatus = null;
    state.tokenStatusRefreshing = false;
    state.tokenStatusError = error.message || "브로커에서 쿼터 측정을 읽지 못했습니다.";
    state.lastSyncAt = null;
    setConnection("offline", `브로커 오프라인 (${BROKER_PORT})`);
    if ($("status")) $("status").textContent =
      `브로커 연결 대기 중 (127.0.0.1:${BROKER_PORT}) — 브로커가 기동하면 자동 복구됩니다`;
    renderTokens();
    renderMainAgent();
    renderHomeStats();
    renderAgents();
    renderTasks();
    renderAiOpsSessions();
    renderHubEcosystem();
    renderHubTodos();
    renderHubPlaybooks();
    renderHubSettings();
  }
}

let activeDragItem = null;
let activeDragContainer = null;
let suppressClick = false;

if (typeof window !== "undefined") {
  window.addEventListener(
    "click",
    (e) => {
      if (suppressClick) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        suppressClick = false;
      }
    },
    true
  );
}

export function setupDragAndDropReorder({
  containerSelector,
  itemSelector,
  storageKey,
  getId = (el) => el.dataset.launcher || el.dataset.provider || el.id,
  findItem,
  anchorSelector,
}) {
  const container = typeof containerSelector === "string" ? document.querySelector(containerSelector) : containerSelector;
  if (!container) return { restoreOrder: () => {}, saveOrder: () => {}, bindAll: () => {}, bindItem: () => {} };

  const defaultFindItem = (cont, id) => {
    try {
      const escaped = CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
      return cont.querySelector(`[data-launcher="${escaped}"], [data-provider="${escaped}"], #${escaped}, #provider-${escaped}`);
    } catch {
      return Array.from(cont.querySelectorAll(`:scope > ${itemSelector}`)).find((el) =>
        el.dataset.launcher === id || el.dataset.provider === id || el.id === id || el.id === `provider-${id}`
      );
    }
  };
  const resolveItem = findItem || defaultFindItem;

  const saveOrder = () => {
    const currentItems = Array.from(container.querySelectorAll(`:scope > ${itemSelector}`));
    const order = currentItems.map(getId).filter(Boolean);
    try {
      localStorage.setItem(storageKey, JSON.stringify(order));
    } catch {
      /* non-critical */
    }
  };

  const restoreOrder = () => {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(storageKey));
    } catch {
      saved = null;
    }
    if (!Array.isArray(saved) || !saved.length) return;

    const anchor = anchorSelector ? container.querySelector(anchorSelector) : null;
    const currentItems = Array.from(container.querySelectorAll(`:scope > ${itemSelector}`));
    const itemMap = new Map();
    for (const el of currentItems) {
      const id = getId(el);
      if (id) itemMap.set(id, el);
    }

    const orderedItems = [];
    for (const id of saved) {
      const el = itemMap.get(id) || resolveItem(container, id);
      if (el && el.parentElement === container && !orderedItems.includes(el)) {
        orderedItems.push(el);
      }
    }
    for (const el of currentItems) {
      if (!orderedItems.includes(el)) {
        if (el.dataset.provider?.startsWith("account:") || el.id === "provider-antigravity-2" || el.dataset.provider === "antigravity-2") {
          const agyIdx = orderedItems.findIndex((item) => item.id === "provider-antigravity" || item.dataset.provider === "antigravity");
          if (agyIdx !== -1) {
            orderedItems.splice(agyIdx + 1, 0, el);
            continue;
          }
        }
        orderedItems.push(el);
      }
    }

    for (const el of orderedItems) {
      if (anchor) {
        container.insertBefore(el, anchor);
      } else {
        container.appendChild(el);
      }
    }
  };

  const bindItem = (item) => {
    if (!item || item.__dndBound) return;
    item.__dndBound = true;
    item.setAttribute("draggable", "true");

    item.addEventListener("mousedown", (e) => {
      const interactive = e.target.closest(
        "button, input, select, textarea, a, label, .provider-toggle, .prewarm-action, .switch-toggle"
      );
      if (interactive && interactive !== item && item.contains(interactive)) {
        item.draggable = false;
      } else {
        item.draggable = true;
      }
    });

    item.addEventListener("mouseup", () => {
      item.draggable = true;
    });

    item.addEventListener("dragstart", (e) => {
      const interactive = e.target.closest(
        "button, input, select, textarea, a, label, .provider-toggle, .prewarm-action, .switch-toggle"
      );
      if (interactive && interactive !== item && item.contains(interactive)) {
        e.preventDefault();
        return;
      }

      activeDragItem = item;
      activeDragContainer = container;
      suppressClick = true;

      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", getId(item) || "");
      }

      setTimeout(() => {
        if (activeDragItem === item) {
          item.classList.add("is-dragging");
        }
      }, 0);
    });

    item.addEventListener("dragenter", () => {
      if (activeDragItem && activeDragItem !== item && activeDragContainer === container && item.parentElement === container) {
        item.classList.add("drag-over");
      }
    });

    item.addEventListener("dragover", (e) => {
      if (!activeDragItem || activeDragItem === item || activeDragContainer !== container || item.parentElement !== container) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "move";
      }
      if (!item.classList.contains("drag-over")) {
        item.classList.add("drag-over");
      }
    });

    item.addEventListener("dragleave", (e) => {
      if (!item.contains(e.relatedTarget)) {
        item.classList.remove("drag-over");
      }
    });

    item.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      item.classList.remove("drag-over");

      if (!activeDragItem || activeDragItem === item || activeDragContainer !== container || item.parentElement !== container) return;

      const currentItems = Array.from(container.querySelectorAll(`:scope > ${itemSelector}`));
      const fromIndex = currentItems.indexOf(activeDragItem);
      const toIndex = currentItems.indexOf(item);

      if (fromIndex !== -1 && toIndex !== -1) {
        if (fromIndex < toIndex) {
          container.insertBefore(activeDragItem, item.nextSibling);
        } else {
          container.insertBefore(activeDragItem, item);
        }
        saveOrder();
      }
    });

    item.addEventListener("dragend", () => {
      item.classList.remove("is-dragging");
      container.querySelectorAll(itemSelector).forEach((el) => el.classList.remove("drag-over"));
      activeDragItem = null;
      activeDragContainer = null;
      setTimeout(() => {
        suppressClick = false;
      }, 150);
    });
  };

  const bindAll = () => {
    container.querySelectorAll(`:scope > ${itemSelector}`).forEach(bindItem);
  };

  // Restore saved order immediately using pure DOM operations (zero dynamic markup)
  restoreOrder();
  bindAll();

  container.addEventListener("dragover", (e) => {
    if (!activeDragItem || activeDragContainer !== container) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "move";
    }
  });

  container.addEventListener("drop", (e) => {
    if (e.target === container && activeDragItem && activeDragContainer === container) {
      e.preventDefault();
      const anchor = anchorSelector ? container.querySelector(anchorSelector) : null;
      if (anchor) {
        container.insertBefore(activeDragItem, anchor);
      } else {
        container.appendChild(activeDragItem);
      }
      saveOrder();
    }
  });

  return { restoreOrder, saveOrder, bindAll, bindItem };
}

function bindEvents() {
  const aiOpsStatus = $("ai-ops-manager-status");
  const aiOpsEndpoint = $("ai-ops-endpoint");
  const aiOpsDesktopOnly = isTauri();
  if (aiOpsStatus) aiOpsStatus.hidden = !aiOpsDesktopOnly;
  if (aiOpsEndpoint) aiOpsEndpoint.disabled = !aiOpsDesktopOnly;
  document.querySelectorAll("[data-ai-ops-action]").forEach((button) => {
    button.disabled = !aiOpsDesktopOnly;
  });
  const aiOpsPlatformGuidance = $("ai-ops-manager-platform-guidance");
  if (aiOpsPlatformGuidance) aiOpsPlatformGuidance.hidden = aiOpsDesktopOnly;
  document.querySelectorAll("[data-ai-ops-action]").forEach((button) => {
    button.addEventListener("click", async () => {
      const action = button.dataset.aiOpsAction;
      if (!isTauri()) {
        if (aiOpsStatus) aiOpsStatus.textContent = "AI Ops task management requires the desktop app.";
        return;
      }
      if (action === "remove" && !window.confirm("Remove the AI Ops scheduled task and unchanged files? Session/review state is preserved.")) return;
      if (aiOpsStatus) aiOpsStatus.textContent = `${action}…`;
      try {
        const raw = await invoke("manage_ai_ops", { action, endpoint: action === "configure" ? (aiOpsEndpoint?.value || "") : null });
        const result = JSON.parse(raw);
        if (aiOpsStatus) aiOpsStatus.textContent = `${result.taskState || "status"}: ${result.message || "Completed."}`;
      } catch (error) {
        if (aiOpsStatus) aiOpsStatus.textContent = String(error?.message || error).slice(0, 500);
      }
    });
  });
  // Navigation dock buttons
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.onclick = () => switchTab(link.dataset.section);
  });
  window.addEventListener("hashchange", () => switchTab(location.hash || initialTabTarget()));
  const settingsLogs = $("settings-logs");
  settingsLogs?.addEventListener("toggle", () => {
    if (state.activeTab === "settings" && settingsLogs.open) void refreshLogs();
  });
  $("workspace-context-select")?.addEventListener("change", () => {
    if ($("workspace-context-path")) $("workspace-context-path").value = "";
    updateWorkspaceContextFromControls();
  });
  $("workspace-context-apply")?.addEventListener("click", updateWorkspaceContextFromControls);
  $("workspace-context-path")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") updateWorkspaceContextFromControls();
  });

  // Theme buttons
  ["titanium", "pearl", "cashmere"].forEach((t) => {
    const btn = $(`theme-btn-${t}`);
    if (btn) btn.onclick = () => applyTheme(t);
  });

  // Squircle Launchers
  if ($("launcher-hub-folder")) {
    $("launcher-hub-folder").onclick = () => openIntegrationModal();
  }

  // Setup free-grid direct pointer drag & resize on token cards.
  providerDndController = null;
  if ($("token-layout-reset-btn")) {
    $("token-layout-reset-btn").onclick = () => {
      state.tokenGridLayout = {};
      saveTokenGridLayout({});
      applyTokenGridLayout();
      showToast("토큰 카드 배치가 기본값으로 초기화되었습니다.");
    };
  }
  if ($("btn-close-integration-modal")) $("btn-close-integration-modal").onclick = closeIntegrationModal;
  if ($("btn-dismiss-integration-modal")) $("btn-dismiss-integration-modal").onclick = closeIntegrationModal;

  if ($("btn-close-clarification-modal")) $("btn-close-clarification-modal").onclick = closeClarificationModal;
  if ($("btn-cancel-clarification")) $("btn-cancel-clarification").onclick = closeClarificationModal;
  if ($("btn-submit-clarification")) {
    $("btn-submit-clarification").onclick = async () => {
      if (!state.activeClarificationTodoId) return;
      const inputs = document.querySelectorAll("#clarification-questions-container input.clarify-answer-input");
      const answers = [];
      inputs.forEach((inp) => {
        const val = inp.value.trim();
        if (val) answers.push({ id: inp.dataset.questionId, answer: val });
      });
      if (!answers.length) {
        showToast("답변을 입력하거나 옵션을 선택하세요.", true);
        return;
      }
      try {
        await api(`/v1/hub/todos/${encodeURIComponent(state.activeClarificationTodoId)}/clarify`, {
          method: "POST",
          body: JSON.stringify({ answers }),
        });
        closeClarificationModal();
        await refreshHub({ force: true });
        showToast("답변이 저장되고 자율 배당 요건이 재평가되었습니다.");
      } catch (err) {
        showToast(`답변 제출 실패: ${err.message}`, true);
      }
    };
  }
  // Ingest form
  if ($("task-ingest-form")) {
    $("task-ingest-form").onsubmit = async (e) => {
      e.preventDefault();
      const input = $("task-input");
      const val = input?.value?.trim();
      if (!val) return;
      const schedulePolicy = $("task-schedule-policy")?.value || "manual";
      const preferredProvider = $("task-schedule-provider")?.value || "auto";
      const autoExecuteApproved = Boolean($("task-schedule-auto-approve")?.checked);
      const skipAnalysis = Boolean($("task-schedule-skip-analysis")?.checked);
      const allowManualCredit = preferredProvider === "google.antigravity.ide" && autoExecuteApproved;
      try {
        await api("/v1/hub/ingest", {
          method: "POST",
          body: JSON.stringify({
            title: val,
            text: val,
            rawText: val,
            originChannel: "tasks-ingest",
            schedulePolicy,
            preferredProvider,
            autoExecuteApproved,
            allowManualCredit,
            skipAnalysis,
            ...(state.workspacePath ? { workspacePath: state.workspacePath } : {}),
          }),
        });
        input.value = "";
        if (schedulePolicy !== "manual" && preferredProvider !== "local.openai-compatible" && !autoExecuteApproved) {
          showToast("할 일이 등록되었습니다. 외부 모델 자동 실행을 위해 '외부 실행 허용'을 체크하세요.");
        } else {
          showToast("새 작업이 허브에 등록되었습니다.");
        }
        await refreshHub({ force: true });
      } catch (err) {
        showToast(`등록 실패: ${err.message}`, true);
      }
    };
  }

  // Segmented Task Filter Buttons
  const filterActiveBtn = $("filter-tasks-active");
  const filterCompletedBtn = $("filter-tasks-completed");
  if (filterActiveBtn && filterCompletedBtn) {
    filterActiveBtn.onclick = () => {
      state.taskFilter = "active";
      filterActiveBtn.classList.add("active");
      filterCompletedBtn.classList.remove("active");
      renderTasks();
      renderAiOpsSessions();
      renderHubTodos();
    };
    filterCompletedBtn.onclick = () => {
      state.taskFilter = "completed";
      filterCompletedBtn.classList.add("active");
      filterActiveBtn.classList.remove("active");
      renderTasks();
      renderAiOpsSessions();
      renderHubTodos();
    };
  }

  // Quick nav buttons on home tab
  document.addEventListener("click", async (e) => {
    // Hub Clarify button -> opens clarification modal
    const clarifyBtn = e.target.closest(".hub-btn-clarify");
    if (clarifyBtn) {
      const todoId = clarifyBtn.dataset.hubClarifyId;
      if (todoId) {
        openClarificationModal(todoId);
        return;
      }
    }

    // Hub Dispatch button
    const dispatchBtn = e.target.closest(".hub-btn-dispatch");
    if (dispatchBtn) {
      const todoId = dispatchBtn.dataset.hubDispatchId;
      try {
        showToast("작업을 브로커에 배당해 실행을 시작합니다…");
        await api(`/v1/hub/todos/${encodeURIComponent(todoId)}/dispatch`, {
          method: "POST",
          body: JSON.stringify({ executeNow: true, asyncExecution: true, approveExternalExecution: true }),
        });
        await refreshHub({ force: true });
        await refresh();
        showToast("🚀 작업 실행이 브로커에서 시작되었습니다.");
      } catch (err) {
        showToast(`배당 실패: ${err.message}`, true);
      }
      return;
    }

    // Hub Mark Ready button (explicit override when local LLM triage is pending/offline)
    const readyBtn = e.target.closest(".hub-btn-mark-ready");
    if (readyBtn) {
      const todoId = readyBtn.dataset.hubReadyId;
      try {
        await api(`/v1/hub/todos/${encodeURIComponent(todoId)}/ready`, {
          method: "POST",
          body: JSON.stringify({}),
        });
        await refreshHub({ force: true });
        showToast("작업을 '배당 준비' 상태로 전환했습니다.");
      } catch (err) {
        showToast(`준비 전환 실패: ${err.message}`, true);
      }
      return;
    }

    // Hub Cancel Schedule button
    const cancelScheduleBtn = e.target.closest(".hub-btn-cancel-schedule");
    if (cancelScheduleBtn) {
      const todoId = cancelScheduleBtn.dataset.hubCancelScheduleId;
      try {
        await api(`/v1/hub/todos/${encodeURIComponent(todoId)}/schedule`, {
          method: "POST",
          body: JSON.stringify({ schedulePolicy: "manual" }),
        });
        await refreshHub({ force: true });
        showToast("자동 실행 예약을 취소했습니다.");
      } catch (err) {
        showToast(`예약 취소 실패: ${err.message}`, true);
      }
      return;
    }

    // Hub Approve button
    const approveBtn = e.target.closest(".hub-btn-approve");
    if (approveBtn) {
      const todoId = approveBtn.dataset.hubApproveId;
      try {
        const res = await api(`/v1/hub/todos/${encodeURIComponent(todoId)}/dispatch`, {
          method: "POST",
          body: JSON.stringify({ action: "approve" }),
        });
        await refreshHub({ force: true });
        showToast(res?.todo?.status === "done" ? "승인이 완료되어 작업이 완료 처리되었습니다." : "승인이 완료되었습니다.");
      } catch (err) {
        showToast(`승인 처리 실패: ${err.message}`, true);
      }
      return;
    }

    // Hub Playbook Add Rule button
    const addRuleBtn = e.target.closest(".hub-btn-add-rule");
    if (addRuleBtn) {
      const category = addRuleBtn.dataset.hubPlaybookCategory || "";
      if (category) openPlaybookRuleModal(category);
      return;
    }

    // Pipeline quick action buttons
    const pipelineBtn = e.target.closest(".pipeline-btn, [data-pipeline]");
    if (pipelineBtn && pipelineBtn.dataset.pipeline) {
      const p = pipelineBtn.dataset.pipeline;
      const presets = {
        research: { title: "리서치 및 웹 탐색", goal: "요구사항에 대한 심층 조사 및 사실 검증을 수행합니다." },
        coding: { title: "코드 구현 및 검증", goal: "모듈 단위 기능 구현 및 테스트 검증을 진행합니다." },
        ingestion: { title: "문서 및 미디어 수집", goal: "Docling/MinerU를 활용하여 문서를 표준 마크다운으로 파싱합니다." },
        org: { title: "정리 및 중복 파일 정리", goal: "czkawka 및 볼트 린터를 실행하여 중복을 검사하고 정리합니다." },
      };
      const preset = presets[p];
      if (preset && $("title") && $("goal")) {
        $("title").value = preset.title;
        $("goal").value = preset.goal;
        showToast(`⚡ ${p.toUpperCase()} 파이프라인 템플릿이 입력되었습니다.`);
      }
    }
  });

  // Hub Todo & Settings Action Buttons
  const handleTodoSync = async () => {
    showToast("마크다운 할 일 파일을 동기화하는 중…");
    try {
      await api("/v1/hub/todos/sync", { method: "POST", body: "{}" });
      await refreshHub({ force: true });
      showToast("마크다운 할 일 동기화가 완료되었습니다.");
    } catch (err) {
      showToast(`동기화 실패: ${err.message}`, true);
    }
  };
  if ($("hub-tasks-todo-sync-btn")) $("hub-tasks-todo-sync-btn").onclick = handleTodoSync;

  if ($("btn-detect-vaults")) {
    $("btn-detect-vaults").onclick = async () => {
      showToast("옵시디언 볼트를 자동 탐색 중…");
      try {
        const eco = await api("/v1/hub/ecosystem?refresh=1");
        const resultsBox = $("vault-discovery-results");
        if (resultsBox) {
          resultsBox.style.display = "";
          resultsBox.replaceChildren();
          const vaults = eco?.vaults || [];
          if (vaults.length === 0) {
            const emptyP = document.createElement("p");
            emptyP.style.color = "var(--text-muted)";
            emptyP.style.fontSize = "12px";
            emptyP.textContent = "감지된 Obsidian 볼트가 없습니다.";
            resultsBox.appendChild(emptyP);
          } else {
            const listDiv = document.createElement("div");
            listDiv.style.display = "flex";
            listDiv.style.flexDirection = "column";
            listDiv.style.gap = "6px";
            for (const v of vaults) {
              const row = document.createElement("div");
              row.style.display = "flex";
              row.style.justifyContent = "space-between";
              row.style.alignItems = "center";
              row.style.background = "var(--glass-surface-subtle)";
              row.style.padding = "6px 10px";
              row.style.borderRadius = "4px";
              row.style.border = "1px solid var(--glass-border-subtle)";

              const span = document.createElement("span");
              span.style.fontSize = "12px";
              span.style.color = "var(--text-main)";
              span.textContent = `${v.name} (${v.path})`;

              const chooseBtn = document.createElement("button");
              chooseBtn.className = "button secondary compact-btn apple-tactile";
              chooseBtn.type = "button";
              chooseBtn.textContent = "선택";
              chooseBtn.onclick = () => {
                if ($("setting-vault-path")) $("setting-vault-path").value = v.path;
                showToast(`볼트 경로가 '${v.name}'(으)로 설정되었습니다.`);
              };

              row.append(span, chooseBtn);
              listDiv.appendChild(row);
            }
            resultsBox.appendChild(listDiv);
          }
        }
        showToast(`볼트 탐색 완료 (${eco?.vaults?.length || 0}개 발견)`);
      } catch (err) {
        showToast(`볼트 탐색 실패: ${err.message}`, true);
      }
    };
  }

  if ($("btn-save-vault-settings")) {
    $("btn-save-vault-settings").onclick = async () => {
      const customVaultPath = $("setting-vault-path")?.value?.trim() || "";
      const customTodoFilePath = $("setting-todo-path")?.value?.trim() || "";
      const autoSyncMarkdown = $("setting-todo-auto-sync")?.checked !== false;
      try {
        await api("/v1/hub/config", {
          method: "PUT",
          body: JSON.stringify({ customVaultPath, customTodoFilePath, autoSyncMarkdown }),
        });
        await refreshHub({ force: true });
        showToast("💾 옵시디언 볼트 및 통합 할 일 저장소 설정이 저장되었습니다.");
      } catch (err) {
        showToast(`설정 저장 실패: ${err.message}`, true);
      }
    };
  }

  if ($("connection-refresh")) $("connection-refresh").onclick = () => void refresh({ force: true });
  if ($("broker-restart-btn")) $("broker-restart-btn").onclick = () => void restartBrokerFromUi();
  if ($("settings-broker-restart-btn")) $("settings-broker-restart-btn").onclick = () => void restartBrokerFromUi();
  if ($("token-refresh-btn")) $("token-refresh-btn").onclick = async () => {
    showToast("실시간 쿼터를 갱신 중입니다…");
    await refresh({ force: true });
    showToast("AI 모델 쿼터가 최신 상태로 갱신되었습니다.");
  };

  document.querySelector(".token-providers-grid")?.addEventListener("click", (e) => {
    const prewarmBtn = e.target.closest(".prewarm-settings-btn[data-prewarm-target]");
    if (prewarmBtn) {
      e.stopPropagation();
      const cardEmail = prewarmBtn.closest(".provider-card")?.dataset.accountEmail || "";
      openPrewarmModal(prewarmBtn.dataset.prewarmTarget, cardEmail);
      return;
    }
    const toggleBtn = e.target.closest(".provider-toggle[data-provider]");
    if (!toggleBtn || toggleBtn.classList.contains("provider-toggle-delete")) return;
    const k = toggleBtn.dataset.provider;
    if (k) toggleProvider(k);
  });
  const cardEditToggle = $("token-card-edit-toggle");
  if (cardEditToggle) cardEditToggle.onclick = () => setTokenCardEditing(!tokenCardEditing);
  const cardEditorList = $("token-card-editor-list");
  cardEditorList?.addEventListener("click", (event) => {
    const action = event.target.closest("[data-token-card-remove], [data-token-card-restore]");
    if (!action) return;
    const removeId = action.dataset.tokenCardRemove;
    const restoreId = action.dataset.tokenCardRestore;
    if (removeId && !tokenCardEditing) return;
    if (removeId) removedTokenCards.add(removeId);
    if (restoreId) removedTokenCards.delete(restoreId);
    persistRemovedTokenCards();
    applyProviderVisibility();
    const next = removeId
      ? cardEditorList.querySelector(`[data-token-card-restore="${CSS.escape(removeId)}"]`)
      : tokenCardEditing && cardEditorList.querySelector(`[data-token-card-remove="${CSS.escape(restoreId)}"]`);
    (next || cardEditToggle)?.focus();
    showToast(removeId ? "토큰 카드가 삭제되었습니다." : "토큰 카드가 다시 추가되었습니다.");
  });
  $("token-card-empty-settings-link")?.addEventListener("click", openTokenCardEditor);

  const restoreAllHiddenItems = () => {
    for (const k of Object.keys(providerVisibility)) providerVisibility[k] = true;
    for (const s of VIEW_SECTIONS) sectionVisibility[s.key] = true;
    persistProviderVisibility();
    persistSectionVisibility();
    applyProviderVisibility();
    applySectionVisibility();
    showToast("숨긴 카드와 영역을 모두 표시했습니다.");
  };
  if ($("provider-visibility-reset")) $("provider-visibility-reset").onclick = restoreAllHiddenItems;
  if ($("token-card-empty-restore-all")) $("token-card-empty-restore-all").onclick = restoreAllHiddenItems;
  $("view-tokens")?.addEventListener("click", (e) => {
    const hideBtn = e.target.closest("[data-hide-section]");
    if (!hideBtn) return;
    e.preventDefault();
    e.stopPropagation();
    const key = hideBtn.dataset.hideSection;
    if (key) toggleSectionVisibility(key, false);
  });
  $("section-visibility-editor-list")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-section-toggle]");
    if (!btn) return;
    const key = btn.dataset.sectionToggle;
    if (key) toggleSectionVisibility(key);
  });
  applyProviderVisibility();
  applySectionVisibility();

  if ($("btn-open-token-detail")) {
    $("btn-open-token-detail").onclick = () => {
      switchTab("tokens");
      const details = $("token-details");
      if (details) {
        details.hidden = false;
        details.style.display = "";
        details.open = true;
        requestAnimationFrame(() => {
          details.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
    };
  }

  $("btn-close-prewarm-modal")?.addEventListener("click", closePrewarmModal);
  $("btn-dismiss-prewarm-modal")?.addEventListener("click", closePrewarmModal);
  $("prewarm-settings-modal")?.addEventListener("click", (e) => {
    if (e.target === $("prewarm-settings-modal")) closePrewarmModal();
  });

  $("btn-close-playbook-modal")?.addEventListener("click", closePlaybookRuleModal);
  $("btn-cancel-playbook-modal")?.addEventListener("click", closePlaybookRuleModal);
  $("playbook-rule-modal")?.addEventListener("click", (e) => {
    if (e.target === $("playbook-rule-modal")) closePlaybookRuleModal();
  });
  $("playbook-rule-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const category = state.activePlaybookCategory;
    const trigger = $("playbook-rule-trigger")?.value?.trim();
    const rule = $("playbook-rule-text")?.value?.trim();
    if (!category || !trigger || !rule) {
      showToast("트리거 조건과 절차 규칙을 모두 입력하세요.", true);
      return;
    }
    const existing = (state.hubOverview?.playbooks || state.hubPlaybooks || []).find((p) => p.category === category);
    const base = existing
      ? { ...existing, episodic: [...(existing.episodic || [])], semantic: [...(existing.semantic || [])], procedural: [...(existing.procedural || [])] }
      : { category, label: category, episodic: [], semantic: [], procedural: [] };
    base.procedural.push({
      id: "proc-" + Date.now(),
      trigger,
      rule,
      recordedAt: new Date().toISOString(),
    });
    try {
      await api("/v1/hub/playbooks", {
        method: "POST",
        body: JSON.stringify(base),
      });
      await refreshHub({ force: true });
      closePlaybookRuleModal();
      showToast("새 절차 규칙이 플레이북에 저장되었습니다.");
    } catch (err) {
      showToast(`규칙 저장 실패: ${err.message}`, true);
    }
  });

  const syncNotifyToggles = (checked) => {
    const previous = state.notifyOnFullTokens;
    state.notifyOnFullTokens = checked;
    state.quotaSettings.notifyOnFull = checked;
    if ($("setting-token-notify-toggle")) $("setting-token-notify-toggle").checked = checked;
    if (checked) {
      requestNotificationPermission();
    }
    void saveQuotaSettings({ message: checked ? "토큰 100% 완충 시 알림이 켜졌습니다." : "토큰 100% 완충 시 알림이 꺼졌습니다." }).then((saved) => {
      if (!saved && state.notifyOnFullTokens === checked) {
        state.notifyOnFullTokens = previous;
        state.quotaSettings.notifyOnFull = previous;
        if ($("setting-token-notify-toggle")) $("setting-token-notify-toggle").checked = previous;
      }
    });
  };

  if ($("setting-token-notify-toggle")) {
    $("setting-token-notify-toggle").checked = state.notifyOnFullTokens;
    $("setting-token-notify-toggle").onchange = (e) => syncNotifyToggles(e.target.checked);
  }

  if ($("btn-test-notification")) {
    $("btn-test-notification").onclick = () => {
      requestNotificationPermission();
      playFullChime();
      showToast("🔔 [테스트 알림] 토큰 100% 완충 알림 및 차임벨이 정상적으로 작동합니다.");
      sendDesktopNotification("🎉 [테스트] Integrated Power 토큰 완충 알림", "AI 모델 토큰이 100% 충전되었을 때 이와 같은 알림과 사운드가 재생됩니다.");
    };
  }

  if ($("setting-autostart-toggle")) {
    $("setting-autostart-toggle").onchange = async (e) => {
      const enabled = e.target.checked;
      try {
        const res = await api("/v1/system/autostart", {
          method: "POST",
          body: JSON.stringify({ enabled }),
        });
        state.autoStartEnabled = Boolean(res.enabled);
        renderAutoStartTarget(res);
        showToast(state.autoStartEnabled ? "OS 시작 시 자동 실행이 등록되었습니다." : "OS 시작 시 자동 실행이 해제되었습니다.");
      } catch (err) {
        showToast(`자동 실행 설정 실패: ${err.message}`, true);
        e.target.checked = state.autoStartEnabled;
      }
    };
  }

  const pollSelect = $("setting-poll-interval-select");
  if (pollSelect) {
    pollSelect.value = String(state.pollInterval);
    pollSelect.onchange = (e) => {
      const newInterval = clampPollInterval(Number(e.target.value));
      setPollInterval(newInterval);
    };
  }

  const taskbarToggle = $("setting-taskbar-toggle");
  const taskbarGuidance = $("setting-taskbar-guidance");
  const isTauriShell = () => {
    try {
      return isTauri() && Boolean(getCurrentWindow());
    } catch {
      return false;
    }
  };
  if (taskbarToggle) {
    const inTauri = isTauriShell();
    if (!inTauri) {
      taskbarToggle.disabled = true;
      if (taskbarGuidance) taskbarGuidance.hidden = false;
    } else {
      taskbarToggle.disabled = false;
      if (taskbarGuidance) taskbarGuidance.hidden = true;
      taskbarToggle.checked = localStorage.getItem("ip_taskbar_visible") !== "false";
      taskbarToggle.onchange = async (e) => {
        const show = e.target.checked;
        localStorage.setItem("ip_taskbar_visible", String(show));
        try {
          const win = getCurrentWindow();
          await win.setSkipTaskbar(!show);
          if (!show) await win.hide();
          else await win.show();
          showToast(show ? "창이 작업표시줄에 표시됩니다." : "창이 트레이로 축소되었습니다.");
        } catch (err) {
          showToast(`작업표시줄 설정 실패: ${err.message}`, true);
          e.target.checked = localStorage.getItem("ip_taskbar_visible") !== "false";
        }
      };
    }
  }

  const gaugeToggle = $("setting-gauge-ticks");
  if (gaugeToggle) {
    gaugeToggle.checked = gaugeTicksEnabled();
    gaugeToggle.onchange = (e) => {
      localStorage.setItem("ip_gauge_ticks", String(e.target.checked));
      renderTokens();
    };
  }

  const updateStatusEl = $("setting-update-status");
  const updateCheckBtn = $("setting-update-check-btn");
  const updateInstallBtn = $("setting-update-install-btn");
  const runUpdateCheck = async () => {
    if (!isTauriShell() || !updateCheckBtn) return;
    updateCheckBtn.disabled = true;
    if (updateStatusEl) updateStatusEl.textContent = "최신 버전을 확인하는 중…";
    try {
      const raw = await invoke("check_for_update");
      const info = JSON.parse(raw);
      if (info.available) {
        if (updateStatusEl) updateStatusEl.textContent = `새 버전 v${info.version} 사용 가능 (현재 v${info.currentVersion})`;
        if (updateInstallBtn) updateInstallBtn.hidden = false;
      } else {
        if (updateStatusEl) updateStatusEl.textContent = `최신 버전(v${info.currentVersion})을 사용 중입니다.`;
        if (updateInstallBtn) updateInstallBtn.hidden = true;
      }
    } catch (err) {
      if (updateStatusEl) updateStatusEl.textContent = `업데이트 확인 실패: ${err?.message || err}`;
    } finally {
      updateCheckBtn.disabled = false;
    }
  };
  if (updateCheckBtn) {
    if (!isTauriShell()) {
      updateCheckBtn.disabled = true;
      if (updateStatusEl) updateStatusEl.textContent = "자동 업데이트는 Windows 설치 앱에서 지원됩니다.";
    } else {
      updateCheckBtn.onclick = () => { void runUpdateCheck(); };
      if (updateInstallBtn) {
        updateInstallBtn.onclick = async () => {
          updateInstallBtn.disabled = true;
          if (updateStatusEl) updateStatusEl.textContent = "업데이트 다운로드 및 설치 중…";
          try {
            await invoke("install_update");
          } catch (err) {
            if (updateStatusEl) updateStatusEl.textContent = `업데이트 설치 실패: ${err?.message || err}`;
            updateInstallBtn.disabled = false;
          }
        };
      }
      void listen("ipcc-update-available", (event) => {
        const ver = event?.payload ? String(event.payload) : "";
        if (ver) {
          if (updateStatusEl) updateStatusEl.textContent = `새 버전 v${ver} 업데이트가 준비되었습니다.`;
          if (updateInstallBtn) updateInstallBtn.hidden = false;
          showToast(`새 버전 v${ver} 업데이트가 있습니다. 설정에서 바로 설치할 수 있습니다.`);
        }
      }).catch(() => {});
      void listen("ipcc-open-settings-update", () => {
        switchTab("settings");
        void runUpdateCheck();
      }).catch(() => {});
    }
  }

  const extErr = $("ext-error");
  const extAdd = $("ext-add");
  const readForm = () => ({
    name: $("ext-name")?.value?.trim() || "",
    baseUrl: $("ext-url")?.value?.trim() || "",
    apiKey: $("ext-apikey")?.value?.trim() || "",
    defaultModel: $("ext-model")?.value?.trim() || "",
    quotaUrl: $("ext-quota")?.value?.trim() || "",
    discoverModels: $("ext-discover")?.checked !== false,
    pollMs: (Number($("ext-poll")?.value || 60) || 60) * 1000,
  });
  if (extAdd) {
    extAdd.onclick = () => {
      if (extErr) extErr.textContent = "";
      const f = readForm();
      const ok = addExternalProvider(f.name, f.baseUrl, f.quotaUrl, f.apiKey, f.defaultModel, f.discoverModels, f.pollMs);
      if (ok) {
        for (const id of ["ext-name", "ext-url", "ext-apikey", "ext-model", "ext-quota"]) {
          const el = $(id);
          if (el) el.value = "";
        }
        const tr = $("ext-test-result");
        if (tr) { tr.style.display = "none"; tr.replaceChildren(); }
      } else if (extErr) {
        const { error } = validateExternalProvider(f);
        extErr.textContent = error || "잘못된 값";
      }
    };
  }
  const extTest = $("ext-test");
  if (extTest) {
    extTest.onclick = () => {
      if (extErr) extErr.textContent = "";
      void testExternalProvider();
    };
  }
  const extToggle = $("external-providers-toggle");
  if (extToggle) {
    extToggle.onclick = () => {
      switchTab("settings");
      const advanced = $("settings-advanced");
      if (advanced instanceof HTMLDetailsElement) advanced.open = true;
      requestAnimationFrame(() => $("settings-external-providers")?.scrollIntoView({ behavior: "smooth", block: "start" }));
    };
  }

  if ($("log-refresh-btn")) $("log-refresh-btn").onclick = () => void refreshLogs();
  if ($("log-copy-btn")) {
    $("log-copy-btn").onclick = async () => {
      const content = $("log-lines")?.textContent || "";
      await copyToClipboard(content, "브로커 로그가 클립보드에 복사되었습니다.");
    };
  }

  if ($("main-agent-select")) {
    $("main-agent-select").onchange = (e) => {
      state.mainProvider = e.target.value;
      renderMainAgent();
    };
  }

  if ($("create")) {
    $("create").onclick = async () => {
      try {
        const allowExternal = Boolean($("manual-allow-external")?.checked);
        await api("/v1/tasks", {
          method: "POST",
          body: JSON.stringify({
            title: $("title").value,
            goal: $("goal").value,
            workspacePath: $("workspace").value || undefined,
            originProvider: state.mainProvider,
            privacy: allowExternal ? "external-approved" : "private",
            ...(allowExternal ? { budget: { allowApiSpend: true, maxParticipants: 2 } } : {}),
          }),
        });
        if ($("title")) $("title").value = "";
        if ($("goal")) $("goal").value = "";
        showToast("새 작업이 성공적으로 등록되었습니다.");
        await refresh();
      } catch (error) {
        showToast(`작업 생성 실패: ${error.message}`, true);
      }
    };
  }

  document.addEventListener("click", async (event) => {
    const control = event.target.closest("button");
    if (!control) return;

    try {
      if (control.classList.contains("copy-chatgpt-mcp")) {
        await copyToClipboard(`${API}/mcp`, "📋 ChatGPT 맞춤형 MCP SSE URL이 복사되었습니다.");
      } else if (control.classList.contains("copy-chatgpt-stdio")) {
        const spec = await api("/v1/integrations/chatgpt/spec").catch(() => null);
        const entry = spec?.spec || spec?.snippet || { command: "node", args: [`${API}/mcp`] };
        await copyToClipboard(JSON.stringify({ mcpServers: { "integrated-power": entry } }, null, 2), "ChatGPT STDIO 설정 JSON이 복사되었습니다.");
      } else if (control.classList.contains("register-claude")) {
        const res = await api("/v1/integrations/claude/register", { method: "POST", body: JSON.stringify({ confirm: true }) });
        showToast(`Claude Desktop에 Integrated Power MCP가 등록되었습니다 (${res.changed ? "신규 등록" : "이미 최신"}). Claude를 재시작하세요.`);
        await refresh();
      } else if (control.classList.contains("copy-claude-mcp")) {
        try {
          const spec = await api("/v1/integrations/claude/spec");
          await copyToClipboard(spec.snippet || JSON.stringify(spec.spec, null, 2), "📋 Claude 설정 JSON이 복사되었습니다.");
        } catch (err) {
          showToast("설정 복사 실패: " + err.message, true);
        }
      } else if (control.classList.contains("copy-generic-mcp")) {
        try {
          const spec = await api("/v1/integrations/mcp/spec");
          await copyToClipboard(spec.snippet || JSON.stringify(spec.spec, null, 2), "📋 MCP 설정 JSON이 복사되었습니다.");
        } catch (err) {
          showToast("설정 복사 실패: " + err.message, true);
        }
      } else if (control.classList.contains("delegate")) {
        const taskObj = (state.tasks || []).find((t) => t.id === control.dataset.task);
        await api("/v1/tasks/delegate", {
          method: "POST",
          body: JSON.stringify({
            taskId: control.dataset.task,
            provider: state.mainProvider,
            prompt: taskObj?.goal || taskObj?.title || $("goal")?.value?.trim() || "작업 위임",
            expectedRevision: Number(control.dataset.revision),
          }),
        });
        showToast("작업이 성공적으로 위임되었습니다.");
        await refresh();
      } else if (control.classList.contains("cancel")) {
        await api(`/v1/tasks/${encodeURIComponent(control.dataset.task)}/cancel`, {
          method: "POST",
          body: JSON.stringify({ expectedRevision: Number(control.dataset.revision) }),
        });
        showToast("작업이 취소되었습니다.");
        await refresh();
      } else if (control.classList.contains("approve")) {
        await api(`/v1/approvals/${encodeURIComponent(control.dataset.approval)}/approve`, {
          method: "POST",
          body: JSON.stringify({ expectedRevision: Number(control.dataset.revision) }),
        });
        showToast("요청이 승인되었습니다.");
        await refresh();
      }
    } catch (err) {
      showToast(`동작 실패: ${err.message}`, true);
    }
  });
}

const PROVIDER_VIS_KEY = "ip_provider_visibility";
const PROVIDER_KEYS = ["antigravity", "antigravity-2", "openai", "claude", "local"];
const loadProviderVisibility = () => {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(PROVIDER_VIS_KEY) || "{}");
  } catch {
    stored = null;
  }
  const out = typeof stored === "object" && stored !== null ? { ...stored } : {};
  for (const k of PROVIDER_KEYS) {
    if (typeof out[k] !== "boolean") out[k] = true;
  }
  return out;
};
const persistProviderVisibility = () => {
  try {
    localStorage.setItem(PROVIDER_VIS_KEY, JSON.stringify(providerVisibility));
  } catch {
    /* non-critical */
  }
};
const providerVisibility = loadProviderVisibility();
const REMOVED_TOKEN_CARDS_KEY = "ip_removed_provider_cards";
const loadRemovedTokenCards = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(REMOVED_TOKEN_CARDS_KEY) || "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === "string" && id.startsWith("provider-")) : []);
  } catch {
    return new Set();
  }
};
const removedTokenCards = loadRemovedTokenCards();
let tokenCardEditing = false;

const persistRemovedTokenCards = () => {
  try {
    localStorage.setItem(REMOVED_TOKEN_CARDS_KEY, JSON.stringify([...removedTokenCards]));
  } catch {
    /* non-critical */
  }
};

function renderTokenCardEditor(cards) {
  const list = $("token-card-editor-list");
  if (!list) return;
  const entries = cards
    .filter((card) => card.id && card.dataset.slotEmpty !== "true")
    .map((card) => ({
      id: card.id,
      label: card.querySelector(".provider-pill")?.textContent?.trim() || card.dataset.externalId || card.id,
      removed: removedTokenCards.has(card.id),
    }));
  const signature = JSON.stringify(entries);
  if (list.dataset.renderSignature === signature) return;
  list.dataset.renderSignature = signature;
  list.replaceChildren();
  if (!entries.length) {
    list.append(node("p", "표시할 토큰 카드가 없습니다.", "muted"));
    return;
  }
  for (const entry of entries) {
    const row = node("div", undefined, "provider-card-editor-item");
    row.setAttribute("role", "listitem");
    const label = node("span", entry.label, "provider-card-editor-label");
    const action = document.createElement("button");
    action.type = "button";
    action.className = "button secondary compact-btn apple-tactile";
    if (entry.removed) {
      action.dataset.tokenCardRestore = entry.id;
      action.textContent = "다시 추가";
      action.setAttribute("aria-label", entry.label + " 카드 다시 추가");
    } else {
      action.dataset.tokenCardRemove = entry.id;
      action.textContent = "삭제";
      action.setAttribute("aria-label", entry.label + " 카드 삭제");
    }
    row.append(label, action);
    list.append(row);
  }
}

function setTokenCardEditing(enabled) {
  tokenCardEditing = Boolean(enabled);
  document.querySelectorAll("#view-tokens .token-providers-grid").forEach((grid) => {
    grid.classList.toggle("token-cards-editing", tokenCardEditing);
  });
  $("token-card-editor-list")?.classList.toggle("token-cards-editing", tokenCardEditing);
  const toggle = $("token-card-edit-toggle");
  if (toggle) {
    toggle.setAttribute("aria-pressed", String(tokenCardEditing));
    toggle.textContent = tokenCardEditing ? "편집 완료" : "편집 모드 시작";
  }
}

function openTokenCardEditor() {
  switchTab("settings");
  const target = $("settings-token-cards");
  requestAnimationFrame(() => {
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

const toggleProvider = (k) => {
  const current = providerVisibility[k] !== false;
  providerVisibility[k] = !current;
  persistProviderVisibility();
  applyProviderVisibility();
};
const applyProviderVisibility = () => {
  const cards = [...document.querySelectorAll("#view-tokens .token-providers-grid .provider-card")];
  let visibleCount = 0;
  for (const card of cards) {
    if (card.dataset.slotEmpty === "true" || removedTokenCards.has(card.id)) {
      card.style.display = "none";
      continue;
    }
    const toggleBtn = card.querySelector(".provider-toggle[data-provider]");
    const key = card.dataset.provider || toggleBtn?.dataset.provider;
    if (!key) continue;
    const isVisible = providerVisibility[key] !== false;
    card.classList.remove("is-collapsed");
    card.style.display = isVisible ? "" : "none";
    if (isVisible) visibleCount += 1;
    if (toggleBtn) {
      toggleBtn.textContent = "숨기기";
      toggleBtn.title = "이 쿼터 카드 숨기기";
      toggleBtn.classList.remove("is-off");
    }
  }
  const empty = $("token-providers-removed-empty");
  if (empty) empty.hidden = visibleCount > 0;
  renderTokenCardEditor(cards);
  renderHiddenPanelsBar();
  applyTokenGridLayout();
};


const SECTION_VIS_KEY = "ip_section_visibility";
const VIEW_SECTIONS = [
  { key: "token-banner", id: "section-token-banner", label: "동기화 요약" },
  { key: "home-actions", id: "section-home-actions", label: "지금 처리할 일" },
  { key: "external-prompt", id: "external-providers-empty-row", label: "외부 provider 안내" },
  { key: "ai-ops-recent", id: "section-ai-ops-recent", label: "최근 감리 결과" },
  { key: "workspace-tasks", id: "workspace-tasks", label: "작업 및 승인" },
  { key: "local-metrics", id: "section-local-metrics", label: "실행 기록·쿼터 이벤트" },
];
const loadSectionVisibility = () => {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(SECTION_VIS_KEY) || "{}");
  } catch {
    stored = null;
  }
  const out = {};
  for (const s of VIEW_SECTIONS) {
    out[s.key] = stored && typeof stored === "object" && typeof stored[s.key] === "boolean" ? stored[s.key] : true;
  }
  return out;
};
const sectionVisibility = loadSectionVisibility();
const persistSectionVisibility = () => {
  try {
    localStorage.setItem(SECTION_VIS_KEY, JSON.stringify(sectionVisibility));
  } catch {
    /* non-critical */
  }
};
const toggleSectionVisibility = (key, forceVisible) => {
  if (!(key in sectionVisibility)) return;
  sectionVisibility[key] = typeof forceVisible === "boolean" ? forceVisible : !sectionVisibility[key];
  persistSectionVisibility();
  applySectionVisibility();
};
const applySectionVisibility = () => {
  for (const s of VIEW_SECTIONS) {
    const el = $(s.id);
    if (!el) continue;
    if (s.key === "external-prompt") {
      el.style.display = (state.externalProviders.length > 0 || sectionVisibility[s.key] === false) ? "none" : "";
    } else {
      el.style.display = sectionVisibility[s.key] !== false ? "" : "none";
    }
  }
  renderSectionVisibilityEditor();
  renderHiddenPanelsBar();
  applyTokenGridLayout();
};

function renderSectionVisibilityEditor() {
  const list = $("section-visibility-editor-list");
  if (!list) return;
  list.replaceChildren();
  for (const s of VIEW_SECTIONS) {
    const visible = sectionVisibility[s.key] !== false;
    const row = node("div", undefined, "provider-card-editor-item");
    row.setAttribute("role", "listitem");
    const label = node("span", s.label, "provider-card-editor-label");
    const action = document.createElement("button");
    action.type = "button";
    action.className = "button secondary compact-btn apple-tactile";
    action.dataset.sectionToggle = s.key;
    action.textContent = visible ? "숨기기" : "다시 표시";
    action.setAttribute("aria-label", `${s.label} 영역 ${visible ? "숨기기" : "다시 표시"}`);
    row.append(label, action);
    list.append(row);
  }
}
function renderHiddenPanelsBar() {
  const bar = $("hidden-panels-bar");
  if (!bar) return;
  const hiddenItems = [];
  const cards = [...document.querySelectorAll("#view-tokens .token-providers-grid .provider-card")];
  for (const card of cards) {
    if (card.dataset.slotEmpty === "true" || removedTokenCards.has(card.id)) continue;
    const key = card.dataset.provider || card.querySelector(".provider-toggle[data-provider]")?.dataset.provider;
    if (!key || providerVisibility[key] !== false) continue;
    const pillText = card.querySelector(".provider-pill")?.textContent?.trim() || key;
    const emailText = card.querySelector(".account-email-tag")?.textContent?.trim();
    const label = emailText && card.querySelector(".account-email-tag")?.style.display !== "none"
      ? `${pillText} (${emailText})`
      : pillText;
    hiddenItems.push({ kind: "provider", key, label });
  }
  for (const s of VIEW_SECTIONS) {
    if (s.key === "external-prompt" && state.externalProviders.length > 0) continue;
    if (sectionVisibility[s.key] === false) {
      hiddenItems.push({ kind: "section", key: s.key, label: s.label });
    }
  }
  if (!hiddenItems.length) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  bar.hidden = false;
  const prefix = node("span", "숨긴 항목:", "hidden-panels-label");
  const chips = hiddenItems.map((item) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "hidden-restore-chip apple-tactile";
    if (item.kind === "provider") {
      chip.dataset.restoreProvider = item.key;
      chip.onclick = () => {
        providerVisibility[item.key] = true;
        persistProviderVisibility();
        applyProviderVisibility();
      };
    } else {
      chip.dataset.restoreSection = item.key;
      chip.onclick = () => toggleSectionVisibility(item.key, true);
    }
    chip.textContent = `＋ ${item.label}`;
    chip.title = `${item.label} 다시 표시`;
    return chip;
  });
  const restoreAll = document.createElement("button");
  restoreAll.type = "button";
  restoreAll.className = "hidden-restore-chip hidden-restore-all apple-tactile";
  restoreAll.textContent = "모두 표시";
  restoreAll.onclick = () => {
    for (const k of Object.keys(providerVisibility)) providerVisibility[k] = true;
    for (const s of VIEW_SECTIONS) sectionVisibility[s.key] = true;
    persistProviderVisibility();
    persistSectionVisibility();
    applyProviderVisibility();
    applySectionVisibility();
  };
  bar.replaceChildren(prefix, ...chips, restoreAll);
}

const EXTERNAL_KEY = "ip_external_providers";

const loadExternalProviders = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(EXTERNAL_KEY) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((p) => p && typeof p === "object" && p.id && p.name && (p.baseUrl || p.url))
      : [];
  } catch {
    return [];
  }
};
const persistExternalProviders = () => {
  try {
    localStorage.setItem(EXTERNAL_KEY, JSON.stringify(state.externalProviders));
  } catch {
    /* non-critical */
  }
};
const externalCard = (p) => {
  const existing = document.getElementById(`provider-external-${p.id}`);
  if (existing) return existing;
  const card = document.createElement("div");
  card.className = "card provider-card provider-card-external liquid-card";
  card.id = `provider-external-${p.id}`;
  card.dataset.externalId = p.id;
  card.dataset.provider = `external-${p.id}`;
  const header = document.createElement("div");
  header.className = "provider-header";
  const pill = document.createElement("span");
  pill.className = "provider-pill";
  pill.textContent = p.name;
  const pillTitle = [p.baseUrl || p.url].filter(Boolean).join(" · ");
  if (pillTitle) pill.title = pillTitle;
  const statusTag = document.createElement("span");
  statusTag.className = "provider-state-tag";
  statusTag.textContent = "연결 중…";
  statusTag.id = `external-status-${p.id}`;
  const toggle = document.createElement("button");
  toggle.className = "provider-toggle apple-tactile";
  toggle.dataset.provider = `external-${p.id}`;
  toggle.title = "이 쿼터 카드 숨기기";
  toggle.textContent = "숨기기";
  toggle.onclick = (e) => {
    e.stopPropagation();
    toggleProvider(`external-${p.id}`);
  };
  const del = document.createElement("button");
  del.className = "provider-toggle provider-toggle-delete apple-tactile";
  del.title = "이 외부 provider를 제거합니다";
  del.textContent = "✕";
  del.onclick = (e) => {
    e.stopPropagation();
    deleteExternalProvider(p.id);
  };
  header.append(pill, statusTag, toggle, del);
  const sub = document.createElement("p");
  sub.className = "window-countdown";
  sub.style.margin = "2px 0 6px 0";
  sub.textContent = (p.baseUrl || p.url) + (p.defaultModel ? " · " + p.defaultModel : "");
  const models = document.createElement("div");
  models.className = "provider-models";
  models.id = `external-windows-${p.id}`;
  card.append(header, sub, models);
  const host = $("external-providers-host");
  const grid = host?.parentElement || document.querySelector(".token-providers-grid");
  if (host && grid) {
    grid.insertBefore(card, host);
  } else if (host) {
    host.appendChild(card);
  }
  return card;
};
const renderExternalProviders = () => {
  const host = $("external-providers-host");
  if (!host) return;
  for (const p of state.externalProviders) externalCard(p);
  for (const el of Array.from(document.querySelectorAll(".provider-card-external"))) {
    const id = el.dataset.externalId;
    const stillRegistered = state.externalProviders.some((p) => p.id === id);
    if (!stillRegistered) el.remove();
  }
  for (const p of state.externalProviders) renderExternalCard(p);
  if (providerDndController) {
    providerDndController.bindAll();
    providerDndController.restoreOrder();
  }
  applyProviderVisibility();
  const emptyRow = $("external-providers-empty-row");
  if (emptyRow) {
    emptyRow.style.display = (state.externalProviders.length > 0 || sectionVisibility["external-prompt"] === false) ? "none" : "";
  }
  const toggleBtn = $("external-providers-toggle");
  if (toggleBtn) toggleBtn.style.display = "";
  renderHiddenPanelsBar();
  applyTokenGridLayout();
};

function getTokenCardLayoutId(card) {
  return card?.dataset?.provider || card?.id || "";
}

function clampGridInt(val, min, max) {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function ensureCardResizeHandles(card) {
  if (!card || card.querySelector(".card-resize-handle")) return;
  for (const dir of ["e", "s", "se"]) {
    const handle = document.createElement("div");
    handle.className = `card-resize-handle resize-${dir}`;
    handle.dataset.resizeDir = dir;
    handle.setAttribute("aria-hidden", "true");
    card.appendChild(handle);
  }
}

function getGridMetrics(gridEl) {
  const rect = gridEl.getBoundingClientRect();
  const cs = getComputedStyle(gridEl);
  const padLeft = parseFloat(cs.paddingLeft) || 0;
  const padRight = parseFloat(cs.paddingRight) || 0;
  const padTop = parseFloat(cs.paddingTop) || 0;
  const contentWidth = Math.max(200, rect.width - padLeft - padRight);
  const colPitch = (contentWidth + TOKEN_GRID_GAP) / TOKEN_GRID_COLS;
  const rowPitch = TOKEN_GRID_ROW_HEIGHT + TOKEN_GRID_GAP;
  return { rect, padLeft, padTop, colPitch, rowPitch };
}

function rectsOverlap(a, b) {
  return (
    a.col < b.col + b.colSpan
    && a.col + a.colSpan > b.col
    && a.row < b.row + b.rowSpan
    && a.row + a.rowSpan > b.row
  );
}

function findFreeGridSlot(layout, existingIds, colSpan, rowSpan) {
  const spanC = clampGridInt(colSpan, TOKEN_GRID_MIN_COL_SPAN, TOKEN_GRID_MAX_COL_SPAN);
  const spanR = clampGridInt(rowSpan, TOKEN_GRID_MIN_ROW_SPAN, TOKEN_GRID_MAX_ROW_SPAN);
  for (let r = 1; r <= 80; r += 1) {
    for (let c = 1; c <= TOKEN_GRID_COLS - spanC + 1; c += 1) {
      const candidate = { col: c, row: r, colSpan: spanC, rowSpan: spanR };
      const hits = existingIds.some((id) => layout[id] && rectsOverlap(candidate, layout[id]));
      if (!hits) return candidate;
    }
  }
  return { col: 1, row: 1, colSpan: spanC, rowSpan: spanR };
}

function resolveGridCollisions(priorityId, visibleIds) {
  const layout = state.tokenGridLayout;
  if (!layout || !layout[priorityId]) return;
  const activeIds = visibleIds.filter((id) => Boolean(layout[id]));
  for (let pass = 0; pass < 30; pass += 1) {
    let moved = false;
    for (const id of activeIds) {
      if (id === priorityId) continue;
      const item = layout[id];
      const blocker = layout[priorityId];
      if (rectsOverlap(item, blocker)) {
        item.row = blocker.row + blocker.rowSpan;
        moved = true;
        continue;
      }
      for (const otherId of activeIds) {
        if (otherId === id || otherId === priorityId) continue;
        const other = layout[otherId];
        if (rectsOverlap(item, other)) {
          if (item.row >= other.row) {
            item.row = other.row + other.rowSpan;
          } else {
            other.row = item.row + item.rowSpan;
          }
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
}

function captureCurrentGridLayout(gridEl) {
  if (!gridEl) return;
  const cards = [...gridEl.querySelectorAll(".provider-card")].filter(
    (c) => getComputedStyle(c).display !== "none"
  );
  if (!cards.length) return;
  const { rect, padLeft, padTop, colPitch, rowPitch } = getGridMetrics(gridEl);
  const measured = [];
  for (const card of cards) {
    const id = getTokenCardLayoutId(card);
    if (!id) continue;
    if (state.tokenGridLayout[id]) {
      measured.push({ id, entry: state.tokenGridLayout[id], isNew: false });
      continue;
    }
    const cr = card.getBoundingClientRect();
    const relX = Math.max(0, cr.left - rect.left - padLeft);
    const relY = Math.max(0, cr.top - rect.top - padTop);
    const colSpan = clampGridInt((cr.width + TOKEN_GRID_GAP) / colPitch, TOKEN_GRID_MIN_COL_SPAN, TOKEN_GRID_MAX_COL_SPAN);
    const col = clampGridInt(relX / colPitch + 1, 1, TOKEN_GRID_COLS - colSpan + 1);
    const rowSpan = clampGridInt(Math.ceil((cr.height + TOKEN_GRID_GAP) / rowPitch), TOKEN_GRID_MIN_ROW_SPAN, TOKEN_GRID_MAX_ROW_SPAN);
    const row = Math.max(1, Math.round(relY / rowPitch) + 1);
    measured.push({ id, entry: { col, row, colSpan, rowSpan }, isNew: true });
  }

  const placedIds = measured.filter((m) => !m.isNew).map((m) => m.id);
  for (const m of measured) {
    if (!m.isNew) continue;
    const hasConflict = placedIds.some((pid) => rectsOverlap(m.entry, state.tokenGridLayout[pid]));
    if (hasConflict) {
      state.tokenGridLayout[m.id] = findFreeGridSlot(state.tokenGridLayout, placedIds, m.entry.colSpan, m.entry.rowSpan);
    } else {
      state.tokenGridLayout[m.id] = m.entry;
    }
    placedIds.push(m.id);
  }
}

function applyTokenGridLayout() {
  const gridEl = document.querySelector("#view-tokens .token-providers-grid");
  if (!gridEl) return;

  const hasCustom = Boolean(state.tokenGridLayout && Object.keys(state.tokenGridLayout).length > 0);
  const useFreeGrid = hasCustom;

  gridEl.classList.toggle("has-free-layout", useFreeGrid);

  const resetBtn = $("token-layout-reset-btn");
  if (resetBtn) {
    resetBtn.hidden = !hasCustom;
  }

  const cards = [...gridEl.querySelectorAll(".provider-card")];
  if (useFreeGrid) {
    const visibleNew = cards.filter(
      (c) => getComputedStyle(c).display !== "none" && getTokenCardLayoutId(c) && !state.tokenGridLayout[getTokenCardLayoutId(c)]
    );
    if (visibleNew.length) {
      const existingIds = Object.keys(state.tokenGridLayout);
      for (const c of visibleNew) {
        const id = getTokenCardLayoutId(c);
        state.tokenGridLayout[id] = findFreeGridSlot(state.tokenGridLayout, existingIds, 4, 8);
        existingIds.push(id);
      }
      saveTokenGridLayout(state.tokenGridLayout);
    }
  }

  for (const card of cards) {
    ensureCardResizeHandles(card);
    card.draggable = false;
    const id = getTokenCardLayoutId(card);
    const pos = id ? state.tokenGridLayout?.[id] : null;
    if (useFreeGrid && pos) {
      const col = clampGridInt(pos.col || 1, 1, TOKEN_GRID_COLS);
      const colSpan = clampGridInt(pos.colSpan || 4, TOKEN_GRID_MIN_COL_SPAN, TOKEN_GRID_COLS - col + 1);
      const row = Math.max(1, Math.round(pos.row || 1));
      const rowSpan = clampGridInt(pos.rowSpan || 6, TOKEN_GRID_MIN_ROW_SPAN, TOKEN_GRID_MAX_ROW_SPAN);
      card.style.gridColumn = `${col} / span ${colSpan}`;
      card.style.gridRow = `${row} / span ${rowSpan}`;
      card.classList.add("has-custom-size");
    } else {
      card.style.removeProperty("grid-column");
      card.style.removeProperty("grid-row");
      card.classList.remove("has-custom-size");
    }
  }
}

let tokenGridInteractionBound = false;
function bindTokenGridInteractions() {
  if (tokenGridInteractionBound) return;
  const gridEl = document.querySelector("#view-tokens .token-providers-grid");
  if (!gridEl) return;
  tokenGridInteractionBound = true;

  gridEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || window.innerWidth <= 520) return;
    const handle = e.target.closest(".card-resize-handle");
    const card = (handle || e.target).closest(".provider-card");
    if (!card || !gridEl.contains(card)) return;
    if (!handle && e.target.closest("button, input, select, textarea, a, label, .prewarm-action, .provider-toggle, .prewarm-settings-btn")) {
      return;
    }

    const cardId = getTokenCardLayoutId(card);
    if (!cardId) return;

    const resizeDir = handle?.dataset?.resizeDir || "";
    const startX = e.clientX;
    const startY = e.clientY;
    const DRAG_THRESHOLD_PX = 5;

    let active = false;
    let orig = null;
    let next = null;
    let colPitch = 1;
    let rowPitch = 1;
    let ghost = null;
    let ghostBadge = null;

    const syncGhostAndCard = (box) => {
      ghost.style.gridColumn = `${box.col} / span ${box.colSpan}`;
      ghost.style.gridRow = `${box.row} / span ${box.rowSpan}`;
      ghostBadge.textContent = `${box.colSpan}×${box.rowSpan}`;
      card.style.gridColumn = `${box.col} / span ${box.colSpan}`;
      card.style.gridRow = `${box.row} / span ${box.rowSpan}`;
    };

    const startInteraction = () => {
      if (active) return;
      active = true;
      window.getSelection?.()?.removeAllRanges?.();
      captureCurrentGridLayout(gridEl);
      applyTokenGridLayout();
      orig = { ...(state.tokenGridLayout[cardId] || { col: 1, row: 1, colSpan: 4, rowSpan: 6 }) };
      next = { ...orig };
      ({ colPitch, rowPitch } = getGridMetrics(gridEl));

      ghost = document.createElement("div");
      ghost.className = "grid-snap-ghost";
      ghostBadge = document.createElement("span");
      ghostBadge.className = "grid-snap-badge";
      ghost.appendChild(ghostBadge);
      gridEl.appendChild(ghost);

      gridEl.classList.add("is-grid-dragging");
      card.classList.add("is-grid-interacting");
      syncGhostAndCard(next);
      try {
        card.setPointerCapture?.(e.pointerId);
      } catch {
        /* ignore pointer capture errors in headless tests */
      }
    };

    if (resizeDir) {
      e.preventDefault();
      startInteraction();
    }

    const onMove = (ev) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        ev.preventDefault();
        startInteraction();
      }
      const dCols = Math.round((ev.clientX - startX) / colPitch);
      const dRows = Math.round((ev.clientY - startY) / rowPitch);
      if (resizeDir) {
        const nextColSpan = (resizeDir === "e" || resizeDir === "se")
          ? clampGridInt(orig.colSpan + dCols, TOKEN_GRID_MIN_COL_SPAN, TOKEN_GRID_COLS - orig.col + 1)
          : orig.colSpan;
        const nextRowSpan = (resizeDir === "s" || resizeDir === "se")
          ? clampGridInt(orig.rowSpan + dRows, TOKEN_GRID_MIN_ROW_SPAN, TOKEN_GRID_MAX_ROW_SPAN)
          : orig.rowSpan;
        next = { col: orig.col, row: orig.row, colSpan: nextColSpan, rowSpan: nextRowSpan };
      } else {
        const nextCol = clampGridInt(orig.col + dCols, 1, TOKEN_GRID_COLS - orig.colSpan + 1);
        const nextRow = Math.max(1, orig.row + dRows);
        next = { col: nextCol, row: nextRow, colSpan: orig.colSpan, rowSpan: orig.rowSpan };
      }
      syncGhostAndCard(next);
    };

    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      if (!active) return;
      ghost?.remove();
      gridEl.classList.remove("is-grid-dragging");
      card.classList.remove("is-grid-interacting");
      state.tokenGridLayout[cardId] = next;
      const visibleIds = [...gridEl.querySelectorAll(".provider-card")]
        .filter((c) => getComputedStyle(c).display !== "none")
        .map(getTokenCardLayoutId)
        .filter(Boolean);
      resolveGridCollisions(cardId, visibleIds);
      saveTokenGridLayout(state.tokenGridLayout);
      applyTokenGridLayout();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  });
}
const renderExternalCard = (p) => {
  const card = document.getElementById(`provider-external-${p.id}`);
  if (!card) return;
  const data = state.externalData[p.id];
  const models = state.externalModels[p.id];
  const statusTag = document.getElementById(`external-status-${p.id}`);
  const container = document.getElementById(`external-windows-${p.id}`);
  if (container) container.replaceChildren();

  const modelChip = (name, isDefault) => {
    const chip = document.createElement("span");
    chip.className = "model-chip" + (isDefault ? " model-chip-default" : "");
    chip.textContent = name;
    chip.title = isDefault ? `기본 모델: ${name}` : name;
    return chip;
  };
  const renderModels = () => {
    if (!models || models.length === 0) return;
    const wrap = document.createElement("div");
    wrap.className = "external-models";
    const count = document.createElement("span");
    count.className = "external-models-count";
    count.textContent = `모델 ${models.length}개`;
    wrap.appendChild(count);
    const shown = models.slice(0, 12);
    for (const m of shown) wrap.appendChild(modelChip(m, m === p.defaultModel));
    if (models.length > shown.length) {
      const more = document.createElement("span");
      more.className = "model-chip model-chip-more";
      more.textContent = `+${models.length - shown.length}`;
      more.title = models.slice(12).join("\n");
      wrap.appendChild(more);
    }
    if (container) container.appendChild(wrap);
  };

  if (!data) {
    if (statusTag) {
      if (!quotaTargetOf(p)) {
        statusTag.textContent = models && models.length ? `정상 · ${models.length}개 모델` : "모델 조회";
        statusTag.className = "provider-state-tag" + (models && models.length ? " online" : "");
      } else {
        statusTag.textContent = "연결 중…";
        statusTag.className = "provider-state-tag";
      }
    }
    renderModels();
    return;
  }
  if (!data.ok) {
    if (!state.brokerOnline) {
      if (statusTag) {
        statusTag.textContent = "브로커 오프라인";
        statusTag.className = "provider-state-tag";
        statusTag.title = `브로커 연결이 끊겨 외부 provider를 조회할 수 없습니다 (127.0.0.1:${BROKER_PORT})`;
      }
      const offErr = document.createElement("p");
      offErr.className = "muted";
      offErr.style.fontSize = "11px";
      offErr.textContent = "브로커 오프라인 — 연결이 복구되면 자동으로 갱신됩니다.";
      if (container) container.appendChild(offErr);
      renderModels();
      return;
    }
    const stale = brokerStale || data.staleBroker;
    if (statusTag) {
      statusTag.textContent = stale ? "브로커 재시작 필요" : "quota 오류";
      statusTag.className = "provider-state-tag critical";
      statusTag.title = stale
        ? `브로커가 외부 provider 기능 없이 기동 중입니다. ${STALE_BROKER_HINT}`
        : (data.error || "quota fetch failed");
    }
    const err = document.createElement("p");
    err.className = "muted";
    err.style.fontSize = "11px";
    err.textContent = stale
      ? `브로커 재시작 필요 — 구버전 브로커가 외부 provider 라우트를 응답하지 않습니다. ${STALE_BROKER_HINT}`
      : (data.error || "응답을 읽을 수 없습니다");
    if (container) container.appendChild(err);
    renderModels();
    return;
  }
  const okTag = data.windows.length > 1 ? "정상 · " + data.windows.length + "개 윈도우" : "정상";
  if (statusTag) {
    statusTag.textContent = okTag;
    statusTag.className = "provider-state-tag online";
  }
  data.windows.forEach((w) => {
    const row = document.createElement("div");
    row.className = "quota-window-row";
    const info = document.createElement("div");
    info.className = "window-info";
    const name = document.createElement("span");
    name.className = "window-name";
    name.textContent = w.label;
    const val = document.createElement("span");
    val.className = "window-val";
    if (w.unavailable) {
      val.textContent = "데이터 없음";
    } else {
      val.textContent = w.percentage.toFixed(1) + "% remaining";
    }
    info.append(name, val);
    const noteEl = document.createElement("p");
    noteEl.className = "window-countdown";
    noteEl.textContent = w.note ? "· " + w.note : "· 외부 엔드포인트 응답";
    const track = document.createElement("div");
    track.className = "progress-track";
    const fill = document.createElement("div");
    fill.className = "progress-fill external" + (w.unavailable ? "" : ` ${w.tone}`);
    fill.style.width = w.unavailable ? "0%" : w.percentage.toFixed(1) + "%";
    track.appendChild(fill);
    row.append(info, noteEl, track);
    if (container) container.appendChild(row);
  });
  renderModels();
  const stamp = document.createElement("p");
  stamp.className = "muted";
  stamp.style.fontSize = "10px";
  stamp.style.marginTop = "6px";
  stamp.textContent = "최근 갱신: " + new Date().toLocaleTimeString("ko-KR");
  if (container) container.appendChild(stamp);
};
const externalDueAt = {};
const externalSeen = new Set();
const quotaTargetOf = (p) => p.quotaUrl || (p.baseUrl ? undefined : p.url);
const fetchExternal = (url, key) =>
  api(`/v1/providers/external?url=${encodeURIComponent(url)}${key ? `&key=${encodeURIComponent(key)}` : ""}`);

const pollExternalProviders = async () => {
  const due = state.externalProviders.filter(
    (p) => p.enabled !== false && (!externalDueAt[p.id] || Date.now() >= externalDueAt[p.id]),
  );
  if (!due.length) return;
  for (const p of due) {
    externalDueAt[p.id] = Date.now() + (p.pollMs || 60_000);
    const quotaTarget = quotaTargetOf(p);
    if (quotaTarget) {
      try {
        const res = await fetchExternal(quotaTarget, p.apiKey);
        brokerStale = false;
        state.externalData[p.id] = parseExternalPayload(p.name, res && res.payload !== undefined ? res.payload : res);
      } catch (error) {
        if (isStaleBrokerError(error)) brokerStale = true;
        state.externalData[p.id] = {
          ok: false,
          name: p.name,
          windows: [],
          error: error instanceof Error ? error.message : String(error),
          staleBroker: isStaleBrokerError(error),
        };
      }
    }
    if (p.discoverModels !== false && p.baseUrl) {
      const candidates = modelDiscoveryUrls(p.baseUrl);
      let found = undefined;
      for (const candidate of candidates) {
        try {
          const res = await fetchExternal(candidate, p.apiKey);
          brokerStale = false;
          const list = parseModelList(res && res.payload !== undefined ? res.payload : res);
          if (list.length) { found = list; break; }
        } catch (error) {
          if (isStaleBrokerError(error)) brokerStale = true;
        }
      }
      state.externalModels[p.id] = found || state.externalModels[p.id] || [];
    }
    if (!externalSeen.has(p.id) && (state.externalData[p.id] || state.externalModels[p.id])) {
      externalSeen.add(p.id);
    }
  }
  renderExternalProviders();
};

const addExternalProvider = (name, baseUrl, quotaUrl, apiKey, defaultModel, discoverModels, pollMs) => {
  const { spec, error } = validateExternalProvider({
    name, baseUrl, quotaUrl, apiKey, defaultModel, discoverModels, pollMs,
  });
  if (error || !spec) {
    showToast("외부 provider 등록 실패: " + (error || "잘못된 값"), true);
    return false;
  }
  const dup = state.externalProviders.some(
    (p) => (p.baseUrl || p.url) === spec.baseUrl || (spec.quotaUrl && (p.quotaUrl || p.url) === spec.quotaUrl),
  );
  if (dup) {
    showToast("이미 등록된 엔드포인트입니다.", true);
    return false;
  }
  state.externalProviders.push(spec);
  persistExternalProviders();
  showToast(`외부 provider "${spec.name}"가 등록되었습니다.`);
  externalDueAt[spec.id] = 0;
  void pollExternalProviders();
  renderExternalProviders();
  return true;
};

const deleteExternalProvider = (id) => {
  const target = state.externalProviders.find((p) => p.id === id);
  state.externalProviders = state.externalProviders.filter((p) => p.id !== id);
  delete state.externalData[id];
  delete state.externalModels[id];
  delete externalDueAt[id];
  persistExternalProviders();
  if (target) showToast(`외부 provider "${target.name}"가 제거되었습니다.`);
  const card = document.getElementById(`provider-external-${id}`);
  if (card) card.remove();
  if (providerDndController) {
    providerDndController.saveOrder();
  }
  renderExternalProviders();
};

const testExternalProvider = async () => {
  const resultBox = $("ext-test-result");
  const name = $("ext-name")?.value?.trim() || "테스트";
  const baseUrl = $("ext-url")?.value?.trim() || "";
  const apiKey = $("ext-apikey")?.value?.trim() || "";
  const quotaUrl = $("ext-quota")?.value?.trim() || "";
  const discover = $("ext-discover")?.checked !== false;
  if (!resultBox) return;
  resultBox.style.display = "";
  resultBox.replaceChildren();
  const line = (text, tone) => {
    const row = document.createElement("p");
    row.style.margin = "2px 0";
    row.style.color = tone === "ok" ? "var(--accent-emerald)" : tone === "err" ? "var(--accent-rose)" : "var(--text-muted)";
    row.textContent = text;
    resultBox.appendChild(row);
  };
  line("테스트 중…", "info");
  if (!baseUrl) {
    line("엔드포인트 URL을 입력하세요.", "err");
    return;
  }
  const { spec, error } = validateExternalProvider({ name, baseUrl, quotaUrl, apiKey, discoverModels: discover });
  if (error || !spec) {
    line("입력값 오류: " + (error || ""), "err");
    return;
  }
  let staleSeen = false;
  if (spec.discoverModels) {
    let discovered = false;
    for (const candidate of modelDiscoveryUrls(spec.baseUrl)) {
      try {
        const res = await fetchExternal(candidate, spec.apiKey);
        staleSeen = false;
        const payload = res && res.payload !== undefined ? res.payload : res;
        const models = parseModelList(payload);
        if (models.length) {
          discovered = true;
          line(`✅ 연결 성공 — ${models.length}개 모델 발견`, "ok");
          const shown = models.slice(0, 8).join(", ");
          line(`   ${shown}${models.length > 8 ? ` … (+${models.length - 8})` : ""}`, "info");
          break;
        }
      } catch (error) {
        if (isStaleBrokerError(error)) staleSeen = true;
      }
    }
    if (staleSeen) {
      line(`⚠️ 브로커 재시작 필요 — ${STALE_BROKER_HINT}`, "err");
    } else if (!discovered) {
      line("⚠️ 모델 목록 조회 불가 (서버가 /v1/models·/api/tags를 안 열 수 있음)", "info");
    }
  }
  if (spec.quotaUrl) {
    try {
      const res = await fetchExternal(spec.quotaUrl, spec.apiKey);
      staleSeen = false;
      const data = parseExternalPayload(name, res && res.payload !== undefined ? res.payload : res);
      if (data.ok) {
        line(`✅ quota — ${data.windows.length}개 윈도우`, "ok");
        for (const w of data.windows) {
          line(`   ${w.label}: ${w.unavailable ? "데이터 없음" : w.percentage.toFixed(1) + "% remaining"}`, "info");
        }
      } else {
        line(`⚠️ quota 응답 해석 불가 — ${data.error}`, "info");
      }
    } catch (error) {
      if (isStaleBrokerError(error)) {
        line(`⚠️ 브로커 재시작 필요 — ${STALE_BROKER_HINT}`, "err");
      } else {
        line("❌ quota 연결 실패: " + (error instanceof Error ? error.message : String(error)), "err");
      }
    }
  }
  line("테스트 완료. 문제없으면 [💾 등록]을 누르세요.", "info");
};

let pollTimer = null;
let pollTimerInterval = state.pollInterval;
function setPollInterval(ms) {
  const previous = state.pollInterval;
  state.pollInterval = ms;
  state.quotaSettings.pollIntervalMs = ms;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(refresh, ms);
  pollTimerInterval = ms;
  void saveQuotaSettings({ message: `데이터 자동 갱신 주기가 ${ms / 1000}초로 설정되었습니다.` }).then((saved) => {
    if (!saved && state.pollInterval === ms) {
      state.pollInterval = previous;
      state.quotaSettings.pollIntervalMs = previous;
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(refresh, previous);
      pollTimerInterval = previous;
      if ($("setting-poll-interval-select")) $("setting-poll-interval-select").value = String(previous);
    }
  });
}

function isIdeActiveAccountEmail(email) {
  const lower = String(email || "").trim().toLowerCase();
  if (!lower) return false;
  const ts = state.tokenStatus;
  if (ts?.activeIdeAccountEmail && String(ts.activeIdeAccountEmail).trim().toLowerCase() === lower) {
    return true;
  }
  const acc = findAccountByEmail(ts?.accounts, lower);
  return Boolean(acc?.isIdeActive);
}

async function restartBrokerFromUi() {
  if (state.brokerRestarting) return;
  state.brokerRestarting = true;
  const topBtn = $("broker-restart-btn");
  const settingsBtn = $("settings-broker-restart-btn");
  const connLabel = $("connection-label");
  if (topBtn) topBtn.disabled = true;
  if (settingsBtn) settingsBtn.disabled = true;
  if (connLabel) connLabel.textContent = "브로커 재시작 중…";
  showToast("🔄 브로커를 재시작하는 중입니다…");
  const wasOffline = !state.brokerOnline;
  const previousPid = state.brokerHealth?.pid;
  let unsupported = false;
  let usedTauriSpawn = false;
  if (wasOffline && isTauri()) {
    try {
      await invoke("restart_broker");
      usedTauriSpawn = true;
    } catch (err) {
      showToast(`브로커 시작 실패: ${err?.message || err}`, true);
    }
  }
  if (!usedTauriSpawn) {
    try {
      const res = await fetch(`${BASE}/v1/broker/restart`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.status === 501) {
        unsupported = true;
        showToast("이 브로커 호스트는 자동 재시작을 지원하지 않습니다.", true);
        return;
      }
    } catch {
      // Expected if broker is offline or socket closes immediately while restarting.
    }
  }
  if (!unsupported) {
    let sawOffline = wasOffline;
    const deadline = Date.now() + (wasOffline && !isTauri() ? 4500 : 15000);
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        const healthRes = await fetch(`${BASE}/health`, { cache: "no-store" });
        if (healthRes.ok) {
          const health = await healthRes.json();
          const pidChanged = previousPid && health?.pid && health.pid !== previousPid;
          if (pidChanged || sawOffline) {
            showToast("✅ 브로커가 재시작되었습니다. 화면을 새로고침합니다…");
            setTimeout(() => window.location.reload(), 400);
            return;
          }
        } else {
          sawOffline = true;
        }
      } catch {
        sawOffline = true;
      }
    }
    if (wasOffline && !isTauri()) {
      showToast("브로커가 완전히 꺼져 있어 브라우저에서 직접 시작할 수 없습니다. Antigravity IDE 또는 IPCC 앱을 실행해 주세요.", true);
    } else {
      showToast("브로커 재시작 응답을 기다리는 중 시간 초과되었습니다. 잠시 후 새로고침해 주세요.", true);
    }
  }
  state.brokerRestarting = false;
  if (topBtn) topBtn.disabled = false;
  if (settingsBtn) settingsBtn.disabled = false;
  void refresh({ force: true });
}

function getModelPrewarmMode(prefix, windowType = "5h", accountEmail = state.activePrewarmAccount) {
  const isWeekly = windowType === "weekly";
  const globalMap = isWeekly ? (state.quotaSettings.weeklyPrewarmModes || {}) : (state.quotaSettings.prewarmModes || {});
  const accountMap = isWeekly ? (state.quotaSettings.accountWeeklyPrewarmModes || {}) : (state.quotaSettings.accountPrewarmModes || {});
  if ((prefix === "antigravity" || prefix === "opus") && accountEmail) {
    const emailLower = String(accountEmail).trim().toLowerCase();
    const override = accountMap[emailLower]?.[prefix];
    if (override) return override;
    if (isIdeActiveAccountEmail(emailLower)) {
      return globalMap[prefix] || "click";
    }
    return "click";
  }
  return globalMap[prefix] || "click";
}

function setModelPrewarmMode(prefix, mode, windowType = "5h", accountEmail = state.activePrewarmAccount) {
  const isWeekly = windowType === "weekly";
  const previousPrewarmModes = { ...state.quotaSettings.prewarmModes };
  const previousPrewarmMode = state.quotaSettings.prewarmMode;
  const previousAccountPrewarmModes = state.quotaSettings.accountPrewarmModes
    ? JSON.parse(JSON.stringify(state.quotaSettings.accountPrewarmModes))
    : {};
  const previousWeeklyPrewarmModes = { ...(state.quotaSettings.weeklyPrewarmModes || { antigravity: "click", opus: "click", codex: "click" }) };
  const previousAccountWeeklyPrewarmModes = state.quotaSettings.accountWeeklyPrewarmModes
    ? JSON.parse(JSON.stringify(state.quotaSettings.accountWeeklyPrewarmModes))
    : {};

  const isAccountScoped = Boolean((prefix === "antigravity" || prefix === "opus") && accountEmail);
  const emailLower = isAccountScoped ? String(accountEmail).trim().toLowerCase() : "";

  if (isWeekly) {
    let nextWeeklyModes = { ...(state.quotaSettings.weeklyPrewarmModes || { antigravity: "click", opus: "click", codex: "click" }) };
    let nextAccountWeeklyModes = state.quotaSettings.accountWeeklyPrewarmModes
      ? { ...state.quotaSettings.accountWeeklyPrewarmModes }
      : {};
    if (isAccountScoped && emailLower) {
      nextAccountWeeklyModes = {
        ...nextAccountWeeklyModes,
        [emailLower]: {
          ...(nextAccountWeeklyModes[emailLower] || {}),
          [prefix]: mode,
        },
      };
      if (isIdeActiveAccountEmail(emailLower)) {
        nextWeeklyModes[prefix] = mode;
      }
    } else {
      nextWeeklyModes[prefix] = mode;
    }
    state.quotaSettings = {
      ...state.quotaSettings,
      weeklyPrewarmModes: nextWeeklyModes,
      accountWeeklyPrewarmModes: nextAccountWeeklyModes,
    };
  } else {
    let nextPrewarmModes = { ...state.quotaSettings.prewarmModes };
    let nextPrewarmMode = state.quotaSettings.prewarmMode;
    let nextAccountModes = state.quotaSettings.accountPrewarmModes
      ? { ...state.quotaSettings.accountPrewarmModes }
      : {};

    if (isAccountScoped && emailLower) {
      nextAccountModes = {
        ...nextAccountModes,
        [emailLower]: {
          ...(nextAccountModes[emailLower] || {}),
          [prefix]: mode,
        },
      };
      if (isIdeActiveAccountEmail(emailLower)) {
        nextPrewarmModes[prefix] = mode;
        if (prefix === "antigravity") nextPrewarmMode = mode;
      }
    } else {
      nextPrewarmModes[prefix] = mode;
      if (prefix === "antigravity") nextPrewarmMode = mode;
    }

    state.quotaSettings = {
      ...state.quotaSettings,
      prewarmModes: nextPrewarmModes,
      prewarmMode: nextPrewarmMode,
      accountPrewarmModes: nextAccountModes,
    };
  }
  renderPrewarmToolbar(state.activePrewarmTarget || "all");
  const windowLabel = isWeekly ? "주간" : "5시간";
  const msg = isAccountScoped
    ? `${accountEmail} · ${prefix} (${windowLabel}) 프리웜 모드가 '${mode}'(으)로 설정되었습니다.`
    : `${prefix} (${windowLabel}) 프리웜 모드가 '${mode}'(으)로 설정되었습니다.`;
  void saveQuotaSettings({ message: msg }).then((saved) => {
    if (!saved) {
      state.quotaSettings = {
        ...state.quotaSettings,
        prewarmModes: previousPrewarmModes,
        prewarmMode: previousPrewarmMode,
        accountPrewarmModes: previousAccountPrewarmModes,
        weeklyPrewarmModes: previousWeeklyPrewarmModes,
        accountWeeklyPrewarmModes: previousAccountWeeklyPrewarmModes,
      };
      renderPrewarmToolbar(state.activePrewarmTarget || "all");
    }
  });
}

function openPrewarmModal(targetKey = "all", accountEmail = "") {
  state.activePrewarmTarget = targetKey;
  state.activePrewarmAccount = String(accountEmail || "").trim();
  const modal = $("prewarm-settings-modal");
  if (!modal) return;
  const titleEl = $("prewarm-modal-title");
  const subEl = $("prewarm-modal-subtitle");
  if ((targetKey === "antigravity" || targetKey === "antigravity-2") && accountEmail) {
    if (titleEl) titleEl.textContent = `${accountEmail} 자동 프리웜 설정`;
    if (subEl) subEl.textContent = `${accountEmail} 계정의 5시간 및 주간(Weekly) 윈도우 프리웜 모드를 설정합니다.`;
  } else if (targetKey === "antigravity") {
    if (titleEl) titleEl.textContent = "Antigravity 자동 프리웜 설정";
    if (subEl) subEl.textContent = "Antigravity 계정의 5시간 및 주간(Weekly) 윈도우 프리웜 모드를 설정합니다.";
  } else if (targetKey === "antigravity-2") {
    if (titleEl) titleEl.textContent = "Antigravity 보조 계정 자동 프리웜 설정";
    if (subEl) subEl.textContent = "Antigravity 계정의 5시간 및 주간(Weekly) 윈도우 프리웜 모드를 설정합니다.";
  } else if (targetKey === "openai") {
    if (titleEl) titleEl.textContent = "OpenAI (ChatGPT) 자동 프리웜 설정";
    if (subEl) subEl.textContent = "OpenAI ChatGPT의 5시간 및 주간(Weekly) 윈도우 프리웜 모드를 설정합니다.";
  } else {
    if (titleEl) titleEl.textContent = "AI 모델 자동 프리웜 설정";
    if (subEl) subEl.textContent = "5시간 및 주간(Weekly) 윈도우 100% 충전 시 자동 프리웜 트리거 정책";
  }
  renderPrewarmToolbar(targetKey);
  modal.classList.remove("hidden");
}

function closePrewarmModal() {
  const modal = $("prewarm-settings-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  state.activePrewarmTarget = "all";
  state.activePrewarmAccount = "";
  renderPrewarmToolbar("all");
}

function openPlaybookRuleModal(category) {
  state.activePlaybookCategory = category;
  const modal = $("playbook-rule-modal");
  if (!modal) return;
  const titleEl = $("playbook-modal-title");
  if (titleEl) titleEl.textContent = `${category} 절차 규칙 추가`;
  if ($("playbook-rule-trigger")) $("playbook-rule-trigger").value = "";
  if ($("playbook-rule-text")) $("playbook-rule-text").value = "";
  modal.classList.remove("hidden");
  requestAnimationFrame(() => $("playbook-rule-trigger")?.focus());
}

function closePlaybookRuleModal() {
  const modal = $("playbook-rule-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  state.activePlaybookCategory = null;
}

function renderPrewarmToolbar(targetKey = state.activePrewarmTarget || "all") {
  const modalBody = $("prewarm-modal-body");
  const el = modalBody;
  if (!el) return;

  const inner = node("div", undefined, "prewarm-toolbar-inner");
  const titleGroup = node("div", undefined, "prewarm-title-group");
  titleGroup.append(
    node("span", "⚡", "prewarm-icon"),
    node("span", "자동 프리웜 설정 (5시간 · 주간):", "prewarm-label"),
  );

  let targets = [
    { key: "antigravity", label: "Gemini" },
    { key: "opus", label: "Claude" },
    { key: "codex", label: "ChatGPT" },
  ];

  if (targetKey === "antigravity" || targetKey === "antigravity-2") {
    targets = [
      { key: "antigravity", label: "Gemini" },
      { key: "opus", label: "Claude" },
    ];
  } else if (targetKey === "openai") {
    targets = [
      { key: "codex", label: "ChatGPT" },
    ];
  }

  const grid = node("div", undefined, "prewarm-targets-grid");
  const windows = [
    { key: "5h", label: "5시간" },
    { key: "weekly", label: "주간" },
  ];
  const modes = [
    { key: "click", label: "Click", title: "수동 클릭 모드" },
    { key: "once", label: "Once", title: "다음 100% 도달 시 1회 자동 실행 후 Click 모드로 복귀" },
    { key: "always", label: "Always", title: "100% 완충 시마다 연속 자동 프리웜" },
  ];

  for (const t of targets) {
    const group = node("div", undefined, "prewarm-target-group");
    group.dataset.prewarmGroup = t.key;
    group.append(node("div", t.label, "prewarm-target-heading"));

    for (const w of windows) {
      const currentMode = getModelPrewarmMode(t.key, w.key);
      const row = node("div", undefined, "prewarm-target-row");
      const label = node("span", w.label, "prewarm-window-label");
      const options = node("div", undefined, "prewarm-mode-options");
      options.setAttribute("role", "radiogroup");
      options.setAttribute("aria-label", `${t.label} ${w.label} Pre-warm Mode`);

      for (const m of modes) {
        const btn = button(m.label, `prewarm-mode-btn ${currentMode === m.key ? "active" : ""}`.trim());
        btn.type = "button";
        btn.dataset.prewarmModel = t.key;
        btn.dataset.prewarmWindowMode = w.key;
        btn.dataset.prewarmMode = m.key;
        btn.title = `${t.label} (${w.label}) - ${m.title}`;
        btn.onclick = () => {
          setModelPrewarmMode(t.key, m.key, w.key);
        };
        options.append(btn);
      }
      row.append(label, options);
      group.append(row);
    }
    grid.append(group);
  }

  inner.append(titleGroup, grid);
  el.replaceChildren(inner);
}

window.triggerPrewarmWindow = async function(windowId, accountEmail) {
  const prefix = prewarmModelByWindow[windowId] || prefixOf[windowId] || windowId;
  if (!prefix) return;
  const windowType = String(windowId).endsWith("-weekly") ? "weekly" : "5h";
  const targetLabel = `${prefix.toUpperCase()}${accountEmail ? ` (${accountEmail})` : ""} ${windowType === "weekly" ? "주간(168시간)" : "5시간"}`;
  showToast(`⚡ ${targetLabel} 윈도우 프리웜 요청 중...`);
  try {
    const bodyObj = {
      model: prefix,
      window: windowType,
      manual: true,
      idempotencyKey: crypto.randomUUID(),
      expectedSettingsRevision: state.quotaSettingsRevision,
    };
    if (accountEmail) bodyObj.account = accountEmail;
    const res = await api("/v1/tokens/prewarm", {
      method: "POST",
      body: JSON.stringify(bodyObj),
    });
    const acct = res.account || accountEmail;
    const acctTag = acct ? ` [${acct}]` : "";
    if (res.status === "dispatched") {
      state.lastManualPrewarmAt = Date.now();
      const details = [];
      if (res.cancelledEarly) details.push("즉시 취소(쿼터 보존)");
      if (typeof res.durationMs === "number") details.push(`${res.durationMs}ms`);
      if (acct) details.push(acct);
      const detailStr = details.length ? ` (${details.join(" · ")})` : " (로그 탭에서 실행 기록 확인 가능)";
      showToast(`⚡ ${prefix.toUpperCase()} 프리웜이 백그라운드에서 실행되었습니다.${detailStr}`);
      setTimeout(() => void refresh(), 5500);
      setTimeout(() => void refresh(), 18000);
    } else if (res.status === "skipped") {
      state.lastManualPrewarmAt = Date.now();
      showToast(`ℹ️ ${prefix.toUpperCase()}${acctTag} 프리웜 건너뜀: ${res.error || res.message || "실행 조건 미충족"}`);
    } else if (res.status === "duplicate") {
      state.lastManualPrewarmAt = Date.now();
      showToast(`⚡ ${prefix.toUpperCase()}${acctTag} 프리웜은 최근에 이미 실행되었습니다.`);
    } else if (res.status === "failed") {
      state.lastManualPrewarmAt = Date.now();
      showToast(`⚠️ ${prefix.toUpperCase()}${acctTag} 프리웜 실패: ${res.error || res.message || "브로커 실행 실패"}`, true);
    } else if (res.ok && !res.status) {
      state.lastManualPrewarmAt = Date.now();
      showToast(`${prefix}${acctTag} 구형 브로커가 요청을 접수했습니다. 실행 여부와 타이머 시작은 확인되지 않습니다.`);
    } else {
      state.lastManualPrewarmAt = Date.now();
      const isFail = !res.ok;
      showToast(`⚠️ ${prefix.toUpperCase()}${acctTag} 프리웜 ${isFail ? "실패" : "건너뜀"}: ${res.error || res.message || "브로커에서 실행하지 않았습니다."}`, isFail);
    }
    void refresh();
  } catch (err) {
    const acctTag = accountEmail ? ` [${accountEmail}]` : "";
    showToast(`⚠️ ${prefix.toUpperCase()}${acctTag} 프리웜 요청 실패: ${err.message}`, true);
  }
};

// Initial theme setup
applyTheme(localStorage.getItem("ipcc.liquidTheme") || "titanium");

// Initial setup
state.externalProviders = loadExternalProviders();
if (!state.tokenStatus) {
  const cached = loadCachedTokenStatusSnapshot();
  if (cached) {
    state.tokenStatus = cached.tokenStatus;
    state.lastSyncAt = cached.lastSyncAt;
    state.tokenStatusRefreshing = true;
  }
}
bindEvents();
switchTab(location.hash || initialTabTarget()); // default Tokens; migrate known tab/hash entries
renderTokens();
renderMainAgent();
renderHomeStats();
renderAgents();
renderTasks();
renderExternalProviders();
applyTokenGridLayout();
bindTokenGridInteractions();
renderHubEcosystem();
renderHubTodos();
renderHubPlaybooks();
renderHubSettings();

if (localStorage.getItem("ip_taskbar_visible") === "false") {
  try {
    if (isTauri()) {
      const win = getCurrentWindow();
      void win.setSkipTaskbar(true).then(() => win.hide()).catch(() => {});
    }
  } catch {
    /* browser dev — nothing to do */
  }
}
void refresh();
void refreshAutoStart();
void pollExternalProviders();
pollTimer = setInterval(refresh, state.pollInterval);
setInterval(() => {
  void pollExternalProviders().catch(() => {});
}, 5000);

const FOCUS_REFRESH_MIN_MS = 5000;
let lastFocusRefreshAt = 0;
const triggerFocusRefresh = () => {
  const now = Date.now();
  if (now - lastFocusRefreshAt < FOCUS_REFRESH_MIN_MS) return;
  lastFocusRefreshAt = now;
  void refresh();
};
window.addEventListener("focus", triggerFocusRefresh);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") triggerFocusRefresh();
});
