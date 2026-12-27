// Lightweight standalone launcher used by the Tauri control center in local
// development and packaging smoke tests. The VSIX and this launcher share the
// same broker implementation; no GUI credentials are read.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const bundledModule = fs.existsSync(path.join(__dirname, "broker-out", "broker", "broker-manifest.json"))
  ? path.join(__dirname, "broker-out", "broker")
  : path.join(__dirname, "src-tauri", "resources", "broker-out", "broker");
const { resolveBrokerPackage } = require("./scripts/broker-package.js");
const brokerPackage = resolveBrokerPackage({
  modulePath: process.env.INTEGRATED_POWER_BROKER_MODULE,
  sourcePath: process.env.INTEGRATED_POWER_BROKER_SOURCE,
  packagePath: process.env.INTEGRATED_POWER_BROKER_PACKAGE || bundledModule,
});
const { prepareCanonicalBrokerLedger, configureBrokerAssets, probeBroker, isAddressInUse } = require("./scripts/canonical-broker-state.js");
configureBrokerAssets(brokerPackage, process.env);
const { IntegratedPowerBroker, createFirstWaveAdapters, startBrokerServer } = require(brokerPackage.entrypointPath);

// The VSIX storagePath module defines the canonical product state root. Keep
// the standalone Tauri launcher on that same root so tasks, approvals and
// telemetry are restored by either host instead of being split by UI.
const stateRoot = process.env.INTEGRATED_POWER_STATE_ROOT || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "IntegratedPower", "state");
process.env.INTEGRATED_POWER_MCP_SERVER ||= path.join(__dirname, "mcp-server.js");
fs.mkdirSync(stateRoot, { recursive: true });
const port = Number.parseInt(process.env.INTEGRATED_POWER_BROKER_PORT || "37241", 10);
(async () => {
  const rawDelay = Number.parseInt(process.env.INTEGRATED_POWER_RESTART_DELAY_MS || "0", 10);
  if (Number.isFinite(rawDelay) && rawDelay > 0) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(5000, rawDelay)));
  }
  if (await probeBroker(port)) {
    console.log(JSON.stringify({ service: "integrated-power-broker", port, bind: "127.0.0.1", attached: true }));
    return;
  }
  const { ledger } = await prepareCanonicalBrokerLedger(brokerPackage, stateRoot);
  const broker = new IntegratedPowerBroker(ledger, createFirstWaveAdapters());
  await broker.initialize();
  let server;
  const shutdown = () => void (server ? server.close().finally(() => process.exit(0)) : process.exit(0));
  const onRestartRequested = () => {
    const child = spawn(process.execPath, [__filename], {
      cwd: __dirname,
      env: { ...process.env, INTEGRATED_POWER_RESTART_DELAY_MS: "500" },
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    shutdown();
  };
  try {
    server = await startBrokerServer(broker, Number.isFinite(port) && port > 0 ? port : 37241, { stateRoot, staticDir: path.join(__dirname, "dist"), onRestartRequested });
  } catch (error) {
    if (!isAddressInUse(error) || !(await probeBroker(port))) throw error;
    console.log(JSON.stringify({ service: "integrated-power-broker", port, bind: "127.0.0.1", attached: true }));
    return;
  }
  console.log(JSON.stringify({ service: "integrated-power-broker", port: server.port, bind: "127.0.0.1", stateRoot }));
  process.once("SIGINT", shutdown); process.once("SIGTERM", shutdown);
})().catch((error) => { console.error(error); process.exitCode = 1; });
