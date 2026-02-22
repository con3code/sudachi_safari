export const DEFAULT_NATIVE_HOST_IDS = [
  "com.con3.Sudachi-Safari-Demo.Extension",
  "com.con3.Sudachi-Safari-Demo"
];

export function expandHostIdVariants(value) {
  if (typeof value !== "string") {
    return [];
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return [];
  }

  const variants = new Set();
  variants.add(trimmed);

  const teamSuffixMatch = trimmed.match(/^(.+?)\s*\(([A-Za-z0-9]{4,})\)$/);
  if (teamSuffixMatch) {
    const bundleId = teamSuffixMatch[1].trim();
    const teamId = teamSuffixMatch[2].trim();
    if (bundleId) {
      variants.add(bundleId);
      variants.add(`${teamId}.${bundleId}`);
    }
  }

  const dotted = trimmed.split(".");
  if (dotted.length > 2 && /^[A-Z0-9]{4,}$/.test(dotted[0])) {
    variants.add(dotted.slice(1).join("."));
  }

  for (const candidate of Array.from(variants)) {
    if (candidate.endsWith(".Extension")) {
      variants.add(candidate.slice(0, -".Extension".length));
    } else {
      variants.add(`${candidate}.Extension`);
    }
  }

  return Array.from(variants).filter((candidate) => /^[A-Za-z0-9.-]+$/.test(candidate));
}

export function buildNativeHostIds(runtimes, explicitHostIds) {
  if (Array.isArray(explicitHostIds) && explicitHostIds.length > 0) {
    const expanded = explicitHostIds.flatMap((hostId) => expandHostIdVariants(hostId));
    return [...new Set(expanded)];
  }

  if (typeof explicitHostIds === "string" && explicitHostIds.trim().length > 0) {
    return [...new Set(expandHostIdVariants(explicitHostIds))];
  }

  const fromRuntime = [];
  for (const runtime of runtimes) {
    const runtimeId = typeof runtime?.id === "string" ? runtime.id.trim() : "";
    if (runtimeId) {
      fromRuntime.push(...expandHostIdVariants(runtimeId));
    }
  }

  const defaults = DEFAULT_NATIVE_HOST_IDS.flatMap((hostId) => expandHostIdVariants(hostId));
  return [...new Set([...fromRuntime, ...defaults])];
}
