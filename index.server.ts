import type { PluginServerContext } from "@getpaseo/plugin/server";
import { overviewAppearance, overviewVisibility } from "./shared/settings";
import { getProjectIconRpc, getRosterRpc } from "./shared/rpc";
import { readProjectIcon, readRoster } from "./server/api";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(overviewAppearance);
  server.registerSettings(overviewVisibility);
  server.handle(getProjectIconRpc, (input, { paseo }) => readProjectIcon(paseo, input.projectId));
  server.handle(getRosterRpc, (input, { paseo }) => readRoster(paseo, input.parentAgentId));
  return () => {};
}
