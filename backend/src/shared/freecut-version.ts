// Cargo package versions include an optional prerelease and build metadata.
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isFreecutVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64) return false;
  const match = versionPattern.exec(value);
  if (!match) return false;
  return !match[1]?.split('.').some((id) => /^0\d+$/.test(id));
}
