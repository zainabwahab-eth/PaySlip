/**
 * A short, readable device name from a User-Agent header, for the list of
 * signed-in devices ("Chrome on macOS"). Best effort: unknown agents fall back
 * to "Unknown device", and API clients keep their own name ("PostmanRuntime").
 */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent?.trim();
  if (!ua) return 'Unknown device';
  const os = osOf(ua);
  const app = appOf(ua);
  if (app && os) return `${app} on ${os}`;
  return app ?? os ?? 'Unknown device';
}

function osOf(ua: string): string | null {
  if (/iPhone|iPad|iPod/.test(ua)) return /iPad/.test(ua) ? 'iPad' : 'iPhone';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}

function appOf(ua: string): string | null {
  // Order matters: Edge and Opera also say "Chrome", Chrome also says "Safari".
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  // Native and API clients usually lead with "Name/1.2.3".
  const first = /^([A-Za-z][\w.-]{1,40})\//.exec(ua);
  if (first && first[1] !== 'Mozilla') return first[1];
  return null;
}
