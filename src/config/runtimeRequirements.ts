export const MINIMUM_NODE_MAJOR = 22;
export const MINIMUM_NODE_MINOR = 18;
export const MINIMUM_NODE_RANGE = `>=${MINIMUM_NODE_MAJOR}.${MINIMUM_NODE_MINOR}`;

export function isSupportedNodeRuntime(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/u.exec(version.trim());
  if (!match) {
    return false;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return Number.isSafeInteger(major) &&
    Number.isSafeInteger(minor) &&
    (major > MINIMUM_NODE_MAJOR || (major === MINIMUM_NODE_MAJOR && minor >= MINIMUM_NODE_MINOR));
}
