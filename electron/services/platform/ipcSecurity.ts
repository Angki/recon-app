export function isTrustedRendererUrl(
  rawUrl: string,
  devServerUrl: string | undefined = process.env.VITE_DEV_SERVER_URL
): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (devServerUrl) {
      return parsed.origin === new URL(devServerUrl).origin;
    }
    return parsed.protocol === 'file:' && /\/dist\/index\.html$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}
