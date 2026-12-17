/**
 * Target normalization & strict SSRF guard for SaaS pricing URLs.
 */

const PRIVATE_IPV4 = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^172\.(1[6-9]|2\d|3[01])\./
];

const BLOCKED_HOSTS = new Set(['localhost', 'localhost.localdomain', 'metadata.google.internal', 'metadata']);

export function isBlockedHost(host) {
  const h = String(host || '').toLowerCase().trim();
  if (!h || BLOCKED_HOSTS.has(h)) return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return true;
  if (h.includes(':')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    if (PRIVATE_IPV4.some((re) => re.test(h))) return true;
    return true;
  }
  return false;
}

export function normalizePricingTarget(rawInput) {
  if (typeof rawInput !== 'string') return { valid: false, reason: 'Target must be a string' };
  const cleaned = rawInput.trim().replace(/^["'\s]+|["'\s,]+$/g, '');
  if (!cleaned) return { valid: false, reason: 'Empty target' };

  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch (_) {
    return { valid: false, reason: `Malformed URL or domain: ${rawInput}` };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: `Unsupported protocol: ${parsed.protocol}` };
  }

  const fullHost = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  const domain = fullHost.startsWith('www.') ? fullHost.slice(4) : fullHost;
  if (isBlockedHost(domain)) {
    return { valid: false, reason: `Blocked or private host: ${domain}` };
  }
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(domain)) {
    return { valid: false, reason: `Invalid public domain: ${domain}` };
  }

  const hasExplicitPath = parsed.pathname && parsed.pathname !== '/' && parsed.pathname.length > 1;
  return {
    valid: true,
    domain,
    origin: `https://${fullHost}`,
    explicitUrl: hasExplicitPath ? parsed.toString() : null
  };
}

export function deduplicateTargets(rawList) {
  const seen = new Set();
  const validTargets = [];
  const invalidEntries = [];

  for (const raw of Array.isArray(rawList) ? rawList : []) {
    const res = normalizePricingTarget(raw);
    if (!res.valid) {
      invalidEntries.push({ input: raw, reason: res.reason });
      continue;
    }
    const key = res.explicitUrl || res.domain;
    if (seen.has(key)) continue;
    seen.add(key);
    validTargets.push(res);
  }
  return { validTargets, invalidEntries };
}
