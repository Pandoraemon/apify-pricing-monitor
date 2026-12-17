import crypto from 'node:crypto';

/**
 * Pure zero-dependency SaaS pricing HTML & JSON-LD extractor + noise-free SHA-256 change fingerprint.
 */

const CANONICAL_TIERS = [
  { name: 'Free', pattern: /^(?:free|hobby|community|personal|forever\s+free|free\s+plan)$/i },
  { name: 'Starter', pattern: /^(?:starter|basic|essential|essentials|lite|individual|standard|creator)$/i },
  { name: 'Pro', pattern: /^(?:pro|plus|professional|developer|maker|core)$/i },
  { name: 'Team', pattern: /^(?:team|teams|collaboration|startup)$/i },
  { name: 'Growth', pattern: /^(?:growth|scale|advanced|premium|performance)$/i },
  { name: 'Business', pattern: /^(?:business|company|organization|org)$/i },
  { name: 'Enterprise', pattern: /^(?:enterprise|custom|dedicated|ultimate)$/i }
];

export function stripHtml(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&euro;/gi, '€')
    .replace(/&pound;/gi, '£')
    .replace(/&#36;/g, '$')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractPageTitle(html) {
  const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}

export function findPricingLinkInHtml(html, baseOrigin) {
  if (!html || typeof html !== 'string') return null;
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const href = m[1].trim();
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!href || href.startsWith('#') || href.startsWith('mailto:')) continue;
    let abs;
    try {
      abs = new URL(href, baseOrigin).toString();
    } catch (_) {
      continue;
    }
    const lower = abs.toLowerCase();
    if (/\/pricing(?:\b|\/|$)|\/plans(?:\b|\/|$)/.test(lower) || text === 'pricing' || text === 'plans & pricing') {
      return abs;
    }
  }
  return null;
}

export function extractJsonLdOffers(html) {
  const offers = [];
  if (!html || typeof html !== 'string') return offers;
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1]);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const rawOffers = item && item.offers ? (Array.isArray(item.offers) ? item.offers : [item.offers]) : [];
        for (const off of rawOffers) {
          if (off && off.price !== undefined && !Number.isNaN(Number(off.price))) {
            offers.push({
              name: off.name || item.name || null,
              currency: String(off.priceCurrency || 'USD').toUpperCase(),
              amount: Number(off.price),
              interval: 'month',
              source: 'json-ld'
            });
          }
        }
      }
    } catch (_) {}
  }
  return offers;
}

export function extractTierNamesFromHeadings(html) {
  const found = [];
  const seen = new Set();
  if (!html || typeof html !== 'string') return found;

  const headingRe = /<(?:h1|h2|h3|h4|span|div|strong|p)\b[^>]*>([^<]{2,36})<\/(?:h1|h2|h3|h4|span|div|strong|p)>/gi;
  let m;
  while ((m = headingRe.exec(html)) !== null) {
    const label = m[1].replace(/\s+/g, ' ').trim();
    if (!label) continue;
    for (const tier of CANONICAL_TIERS) {
      if (tier.pattern.test(label) && !seen.has(tier.name)) {
        seen.add(tier.name);
        found.push(tier.name);
      }
    }
  }

  // Keep canonical tier order (Free -> Starter -> Pro -> Team -> Growth -> Business -> Enterprise)
  const order = CANONICAL_TIERS.map((t) => t.name);
  return found.sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

export function extractPricesFromText(plainText) {
  const prices = [];
  const seen = new Set();
  if (!plainText) return prices;

  // Match currency amounts like "$10 / user / month", "$29/mo", "$199 per month", "€15 / month", "$0"
  const priceRe = /(\$|€|£)\s*(\d{1,4}(?:,\d{3})*(?:\.\d{1,4})?)\s*(?:\/\s*|\s+per\s+)?(user|seat|member|editor|month|mo|yr|year|annually|gb|mb|tb|ip|iops|hour|hr|branch|pipeline|credit|1k|1,000|1000|1m|million)?(?:\s*(?:\/|\s+per\s+)\s*(month|mo|yr|year|annually|hour|hr))?/gi;
  const currencyMap = { $: 'USD', '€': 'EUR', '£': 'GBP' };
  const usageUnitRe = /\b(?:per|\/)\s*(?:gb|mb|tb|kb|ip|iops|hour|hr|branch|pipeline|1k|1,000|1000|1m|million|request|run|compute|cu|credit|token|post|email|row|node|event|invocation|build|minute|min)\b/i;

  let m;
  while ((m = priceRe.exec(plainText)) !== null) {
    const sym = m[1];
    const num = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(num) || num > 50000) continue;

    // Ignore animated digit-roller CSS artifacts like "$ 1 0 per user/month"
    const afterMatch = plainText.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if (/^\s+\d\b/.test(afterMatch)) continue;

    const unit1 = (m[3] || '').toLowerCase();
    const unit2 = (m[4] || '').toLowerCase();
    const snippet = plainText.slice(Math.max(0, m.index - 24), Math.min(plainText.length, m.index + m[0].length + 45)).trim();
    const postSnippet = plainText.slice(m.index, Math.min(plainText.length, m.index + m[0].length + 32));

    // Filter out non-plan monetary mentions like "$100M raised" or "$50 billion"
    if (/billion|million\s+(?:raised|funding|users)|funding|valuation|revenue|award|grant/i.test(snippet)) continue;
    const isUsage = usageUnitRe.test(postSnippet) || ['gb', 'mb', 'tb', 'ip', 'iops', 'hour', 'hr', 'branch', 'pipeline', 'credit', '1k', '1,000', '1000', '1m', 'million'].includes(unit1);
    const hasBillingUnit = isUsage || Boolean(unit1 || unit2) || /\/mo\b|per\s+month|per\s+user|per\s+seat|billed\s+(?:monthly|annually)|plan|tier|free\s+forever|included/i.test(snippet);
    if (!hasBillingUnit) continue;

    let interval = 'month';
    if (isUsage) {
      interval = 'usage';
    } else if (unit1 === 'yr' || unit1 === 'year' || unit1 === 'annually' || unit2 === 'yr' || unit2 === 'year' || unit2 === 'annually') {
      interval = 'year';
    }

    const currency = currencyMap[sym] || 'USD';
    const key = `${currency}:${num}:${interval}`;
    if (seen.has(key)) continue;
    seen.add(key);

    prices.push({
      currency,
      amount: num,
      interval,
      perSeat: unit1 === 'user' || unit1 === 'seat' || unit1 === 'member' || unit1 === 'editor',
      snippet
    });
  }

  const subPrices = prices.filter((p) => p.interval !== 'usage').sort((a, b) => a.amount - b.amount).slice(0, 14);
  const usagePrices = prices.filter((p) => p.interval === 'usage').sort((a, b) => a.amount - b.amount).slice(0, 10);
  return [...subPrices, ...usagePrices];
}

export function analyzePricingPage(html, pricingUrl, previousFingerprint = null) {
  const plainText = stripHtml(html);
  const pageTitle = extractPageTitle(html);
  const jsonLdOffers = extractJsonLdOffers(html);
  const textPrices = extractPricesFromText(plainText);
  const detectedTierNames = extractTierNamesFromHeadings(html);

  // Merge JSON-LD and HTML text prices cleanly
  const allPrices = [...textPrices];
  for (const off of jsonLdOffers) {
    if (!allPrices.some((p) => p.currency === off.currency && p.amount === off.amount)) {
      allPrices.push(off);
    }
  }
  allPrices.sort((a, b) => a.amount - b.amount);

  const usdMonthlyPaid = allPrices
    .filter((p) => p.currency === 'USD' && p.amount >= 2 && p.interval === 'month')
    .map((p) => p.amount);

  const minPaidPriceUsd = usdMonthlyPaid.length > 0 ? usdMonthlyPaid[0] : null;
  const maxListedPriceUsd = usdMonthlyPaid.length > 0 ? usdMonthlyPaid[usdMonthlyPaid.length - 1] : null;

  const hasFreeTier =
    detectedTierNames.includes('Free') ||
    allPrices.some((p) => p.amount === 0) ||
    /\bfree\s+(?:plan|tier|forever)\b|\bstart\s+for\s+free\b|\$0\s*(?:\/\s*mo|per\s+month|forever)/i.test(plainText);

  const hasEnterpriseTier =
    detectedTierNames.includes('Enterprise') ||
    /\bcontact\s+sales\b|\bcustom\s+pricing\b|\benterprise\s+plan\b/i.test(plainText);

  const hasFreeTrial = /\b\d+[\s-]*day\s+free\s+trial\b|\bfree\s+trial\b|\btry\s+free\b/i.test(plainText);

  const discountMatch = plainText.match(/(?:save\s+(?:up\s+to\s+)?\d{1,2}%|\d+\s+months?\s+free|\d{1,2}%\s+off\s+(?:with\s+)?annual)/i);
  const annualDiscountText = discountMatch ? discountMatch[0].trim() : null;

  const pricingModels = [];
  if (hasFreeTier) pricingModels.push('freemium');
  if (allPrices.some((p) => p.perSeat) || /\bper\s+(?:user|seat|member)\b/i.test(plainText)) {
    pricingModels.push('seat_based');
  }
  if (allPrices.some((p) => p.interval === 'usage') || /\bpay[\s-]+as[\s-]+you[\s-]+go\b|\busage[\s-]+based\b|\bcompute\s+unit|\bper\s+1,?000\b|\bcredits?\s+included\b/i.test(plainText)) {
    pricingModels.push('usage_based');
  }
  if (usdMonthlyPaid.length > 0) pricingModels.push('tiered_subscription');
  if (hasEnterpriseTier) pricingModels.push('custom_enterprise');
  if (annualDiscountText) pricingModels.push('annual_discount');
  if (hasFreeTrial) pricingModels.push('free_trial');

  // Noise-free deterministic SHA-256 fingerprint over structural pricing data only
  const canonicalPayload = JSON.stringify({
    tiers: detectedTierNames,
    prices: allPrices.map((p) => `${p.currency}:${p.amount}:${p.interval}:${p.perSeat ? 'seat' : 'flat'}`),
    hasFreeTier,
    hasEnterpriseTier,
    annualDiscountText
  });
  const pricingFingerprint = crypto.createHash('sha256').update(canonicalPayload).digest('hex');
  const pricingChanged = Boolean(previousFingerprint && previousFingerprint !== pricingFingerprint);

  const hasPricingSignals = detectedTierNames.length > 0 || allPrices.length > 0 || hasEnterpriseTier || hasFreeTier;

  return {
    hasPricingSignals,
    pricingUrl,
    pageTitle,
    detectedTierNames,
    extractedPrices: allPrices,
    minPaidPriceUsd,
    maxListedPriceUsd,
    hasFreeTier,
    hasEnterpriseTier,
    hasFreeTrial,
    annualDiscountText,
    pricingModels,
    pricingFingerprint,
    pricingChanged
  };
}
