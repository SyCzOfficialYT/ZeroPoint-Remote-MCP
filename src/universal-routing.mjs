// Shared tool catalog: authorization is evaluated before discovery and dispatch.
export function universalCatalog(live, access, actor) {
  const groups = new Map();
  for (const [id, device] of live) {
    for (const tool of device.tools.values()) {
      if (!access.canCall(actor, id + '__' + tool.name, tool)) continue;
      if (!groups.has(tool.name)) groups.set(tool.name, []);
      groups.get(tool.name).push({id, tool});
    }
  }
  return groups;
}
export function resolveUniversalTool(live, access, actor, name, deviceId) {
  if (typeof deviceId !== 'string' || typeof name !== 'string') return null;
  const tool = live.get(deviceId)?.tools.get(name);
  if (!tool || !access.canCall(actor, deviceId + '__' + name, tool)) return null;
  return {id: deviceId, name, tool};
}
