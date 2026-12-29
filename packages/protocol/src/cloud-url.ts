const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** A cloud running on this machine. */
export function isLoopbackCloudUrl(cloudUrl: string): boolean {
  try {
    return LOOPBACK.has(new URL(cloudUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * A cloud URL is safe to send the `vlk_` bearer token to only over HTTPS, or
 * over plain HTTP to loopback (local dev). Any other scheme/host would leak the
 * credential in cleartext (or to a MITM after an http:// downgrade).
 */
export function isSecureCloudUrl(cloudUrl: string): boolean {
  try {
    const { protocol } = new URL(cloudUrl);
    return protocol === "https:" || (protocol === "http:" && isLoopbackCloudUrl(cloudUrl));
  } catch {
    return false;
  }
}
