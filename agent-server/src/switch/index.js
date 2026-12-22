// Starts one Switch bridge per enabled connector of kind 'switch' and plugs
// them into sendChannelMessage. Loaded by src/index.js only when
// AI_OS_SWITCH_ENABLED=1, by a dynamic import, so the Edge bundle never
// contains it.
import { registerChannelSender } from "../tools/channels.js";
import { createSwitchBridge } from "./bridge.js";

export { createSwitchBridge } from "./bridge.js";
export { SwitchClient } from "./client.js";

export async function startSwitchBridges({ store, cfg, version, log = console, clientFactory, fetchImpl }) {
  const env = cfg.env || {};
  const connectors = (await store.listConnectors()).filter((c) => c.kind === "switch" && c.enabled);
  const bridges = new Map();
  for (const connector of connectors) {
    try {
      const bridge = createSwitchBridge({ store, connector, env, version, log, clientFactory, fetchImpl });
      await bridge.start();
      bridges.set(connector.id, bridge);
      log.info?.(`[switch] bridge ${connector.key} -> ${bridge.settings.baseUrl} (Switch agent ${bridge.settings.switchAgentId})`);
    } catch (err) {
      log.error?.(`[switch] bridge ${connector.key} not started: ${err.message}`);
      await store.updateConnector(connector.id, { status: "error", status_detail: String(err.message).slice(0, 500), last_checked_at: new Date().toISOString() }).catch(() => {});
    }
  }
  registerChannelSender("switch", async (connector, msg) => {
    const bridge = bridges.get(connector.id);
    if (!bridge) throw new Error(`Switch connector ${connector.key} has no running bridge on this server`);
    return bridge.sendReply(msg);
  });
  return {
    bridges,
    async stop() {
      registerChannelSender("switch", null);
      await Promise.allSettled([...bridges.values()].map((b) => b.stop()));
    },
  };
}
