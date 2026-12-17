import { deduplicateTargets } from './normalizer.js';
import { findPricingLinkInHtml, analyzePricingPage } from './extractor.js';

const USER_AGENT = 'SaaSPricingDiffMonitor/1.0 (+https://apify.com/store)';

async function fetchHtml(fetchFn, url, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchFn(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml'
      }
    });
    const text = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      url: resp.url || url,
      text: text.slice(0, 1_500_000)
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url,
      text: '',
      error: err && err.name === 'AbortError' ? 'timeout' : (err && err.message) || 'network_error'
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function auditSinglePricing(targetInfo, options = {}) {
  const fetchFn = options.fetchFn || globalThis.fetch;
  const timeoutMs = options.timeoutMs || 9000;
  const prevMap = options.previousFingerprints || {};
  const prevHash = prevMap[targetInfo.domain] || prevMap[targetInfo.explicitUrl] || null;

  let chosenRes = null;

  if (targetInfo.explicitUrl) {
    const res = await fetchHtml(fetchFn, targetInfo.explicitUrl, timeoutMs);
    if (res.ok && res.text) chosenRes = res;
  } else {
    // Try /pricing first (fastest single-hop hit for 90%+ of SaaS sites)
    const directPricing = await fetchHtml(fetchFn, `${targetInfo.origin}/pricing`, timeoutMs);
    if (directPricing.ok && directPricing.text) {
      chosenRes = directPricing;
    } else {
      // Fallback: probe /plans and homepage link discovery
      const [plansRes, homeRes] = await Promise.all([
        fetchHtml(fetchFn, `${targetInfo.origin}/plans`, Math.min(timeoutMs, 6000)),
        fetchHtml(fetchFn, targetInfo.origin, Math.min(timeoutMs, 6000))
      ]);
      if (plansRes.ok && plansRes.text) {
        chosenRes = plansRes;
      } else if (homeRes.ok && homeRes.text) {
        const discovered = findPricingLinkInHtml(homeRes.text, homeRes.url || targetInfo.origin);
        if (discovered) {
          const discRes = await fetchHtml(fetchFn, discovered, timeoutMs);
          if (discRes.ok && discRes.text) chosenRes = discRes;
        }
      }
    }
  }

  if (!chosenRes) {
    return {
      domain: targetInfo.domain,
      status: 'unreachable',
      billable: false,
      error: 'Could not locate or reach a public pricing page.',
      checkedAt: new Date().toISOString()
    };
  }

  const analysis = analyzePricingPage(chosenRes.text, chosenRes.url, prevHash);
  if (!analysis.hasPricingSignals) {
    return {
      domain: targetInfo.domain,
      pricingUrl: chosenRes.url,
      status: 'no_pricing_detected',
      billable: false,
      error: 'Page loaded but no recognizable public SaaS pricing tiers or prices were found (may require JS rendering or login).',
      checkedAt: new Date().toISOString()
    };
  }

  const tierLabel = analysis.detectedTierNames.length > 0 ? analysis.detectedTierNames.join(', ') : 'Custom / Usage';
  const entryLabel = analysis.minPaidPriceUsd !== null ? `Paid from $${analysis.minPaidPriceUsd}/mo` : 'Custom / Usage pricing';
  const changeLabel = analysis.pricingChanged ? ' [CHANGED!]' : '';
  const pricingSummary =
    `${targetInfo.domain}${changeLabel}: ${tierLabel} | ${entryLabel} | ` +
    `Models: ${analysis.pricingModels.join(', ') || 'standard'} | Hash: ${analysis.pricingFingerprint.slice(0, 12)}`;

  return {
    domain: targetInfo.domain,
    status: 'extracted',
    billable: true,
    pricingUrl: analysis.pricingUrl,
    pageTitle: analysis.pageTitle,
    detectedTierNames: analysis.detectedTierNames,
    minPaidPriceUsd: analysis.minPaidPriceUsd,
    maxListedPriceUsd: analysis.maxListedPriceUsd,
    hasFreeTier: analysis.hasFreeTier,
    hasEnterpriseTier: analysis.hasEnterpriseTier,
    hasFreeTrial: analysis.hasFreeTrial,
    annualDiscountText: analysis.annualDiscountText,
    pricingModels: analysis.pricingModels,
    extractedPrices: analysis.extractedPrices,
    pricingFingerprint: analysis.pricingFingerprint,
    pricingChanged: analysis.pricingChanged,
    pricingSummary,
    checkedAt: new Date().toISOString()
  };
}

export async function monitorPricingBatch(rawTargets, options = {}) {
  const { validTargets, invalidEntries } = deduplicateTargets(rawTargets);
  const concurrency = Math.max(1, Math.min(15, Number(options.maxConcurrency) || 5));
  const onResult = typeof options.onResult === 'function' ? options.onResult : null;

  const results = [];
  let cursor = 0;
  let stopEarly = false;

  async function worker() {
    while (!stopEarly) {
      const idx = cursor++;
      if (idx >= validTargets.length) break;
      const item = await auditSinglePricing(validTargets[idx], options);
      results.push(item);
      if (onResult) {
        const sig = await onResult(item);
        if (sig && sig.stop) stopEarly = true;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, validTargets.length || 1) }, () => worker()));

  for (const bad of invalidEntries) {
    const rec = {
      domain: String(bad.input || ''),
      status: 'invalid_target',
      billable: false,
      error: bad.reason,
      checkedAt: new Date().toISOString()
    };
    results.push(rec);
    if (onResult) await onResult(rec);
  }

  const extracted = results.filter((r) => r.status === 'extracted');
  const changedDomains = extracted.filter((r) => r.pricingChanged).map((r) => r.domain);

  return {
    results,
    summary: {
      totalRequested: Array.isArray(rawTargets) ? rawTargets.length : 0,
      extractedCount: extracted.length,
      changedCount: changedDomains.length,
      changedDomains,
      unreachableCount: results.filter((r) => r.status === 'unreachable' || r.status === 'no_pricing_detected').length,
      invalidCount: invalidEntries.length,
      generatedAt: new Date().toISOString()
    }
  };
}
