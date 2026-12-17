import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizePricingTarget } from '../src/lib/normalizer.js';
import { analyzePricingPage } from '../src/lib/extractor.js';
import { monitorPricingBatch } from '../src/lib/monitor.js';
import { chargePricingCheck } from '../src/lib/billing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Pricing Normalizer & SSRF Protection', () => {
  it('accepts public domains/URLs and blocks internal/private hosts', () => {
    const ok = normalizePricingTarget('https://linear.app/pricing');
    assert.equal(ok.valid, true);
    assert.equal(ok.domain, 'linear.app');
    assert.equal(ok.explicitUrl, 'https://linear.app/pricing');

    for (const bad of ['localhost', '127.0.0.1', '169.254.169.254', '192.168.0.1', 'corp.internal']) {
      assert.equal(normalizePricingTarget(bad).valid, false);
    }
  });
});

describe('SaaS Pricing HTML & Change-Diff Extractor', () => {
  it('extracts tiers, entry/max USD prices, billing models, discounts, and detects SHA-256 diffs', () => {
    const htmlV1 = `
      <html><head><title>Acme Pricing</title></head><body>
        <div>Save 20% with annual billing · 14-day free trial</div>
        <section>
          <h3>Free</h3><p>$0 / month forever</p>
          <h3>Starter</h3><p>$15 / user / month</p>
          <h3>Business</h3><p>$49 / user / month</p>
          <h3>Enterprise</h3><p>Custom pricing — Contact sales</p>
        </section>
      </body></html>
    `;
    const r1 = analyzePricingPage(htmlV1, 'https://acme.com/pricing');
    assert.equal(r1.hasPricingSignals, true);
    assert.deepEqual(r1.detectedTierNames, ['Free', 'Starter', 'Business', 'Enterprise']);
    assert.equal(r1.minPaidPriceUsd, 15);
    assert.equal(r1.maxListedPriceUsd, 49);
    assert.equal(r1.hasFreeTier, true);
    assert.equal(r1.hasEnterpriseTier, true);
    assert.equal(r1.hasFreeTrial, true);
    assert.ok(r1.annualDiscountText.toLowerCase().includes('save 20%'));
    assert.ok(r1.pricingModels.includes('seat_based'));
    assert.equal(r1.pricingChanged, false);

    // Same pricing with noisy marketing banner change -> MUST keep identical fingerprint!
    const htmlNoisy = htmlV1.replace('Acme Pricing', 'Acme Pricing 2026 Holiday Banner');
    const rSame = analyzePricingPage(htmlNoisy, 'https://acme.com/pricing', r1.pricingFingerprint);
    assert.equal(rSame.pricingFingerprint, r1.pricingFingerprint);
    assert.equal(rSame.pricingChanged, false);

    // Actual price increase $15 -> $19 -> MUST flip pricingChanged=true!
    const htmlRaised = htmlV1.replace('$15 / user / month', '$19 / user / month');
    const rDiff = analyzePricingPage(htmlRaised, 'https://acme.com/pricing', r1.pricingFingerprint);
    assert.equal(rDiff.minPaidPriceUsd, 19);
    assert.equal(rDiff.pricingChanged, true);
  });

  it('fairly charges only extracted pricing pages and validates all .actor schemas', async () => {
    const mockFetch = async (url) => {
      if (url === 'https://good.io/pricing') {
        return {
          ok: true,
          status: 200,
          url,
          text: async () => '<html><body><h3>Free</h3><p>$0 / mo</p><h3>Pro</h3><p>$29 / month</p></body></html>'
        };
      }
      throw new Error('ENOTFOUND');
    };

    const charges = [];
    const mockActor = {
      charge: async (opts) => {
        charges.push(opts);
        return { eventChargeLimitReached: false };
      }
    };

    const { summary } = await monitorPricingBatch(['good.io', 'dead.invalid', '127.0.0.1'], {
      fetchFn: mockFetch,
      onResult: async (rec) => {
        if (rec.billable) await chargePricingCheck(mockActor, rec.domain, 'run_p1');
      }
    });

    assert.equal(summary.extractedCount, 1);
    assert.equal(charges.length, 1);
    assert.equal(charges[0].eventName, 'pricing-checked');

    const actorJson = JSON.parse(fs.readFileSync(path.join(ROOT, '.actor', 'actor.json'), 'utf8'));
    assert.equal(actorJson.name, 'saas-pricing-diff-monitor');
    assert.ok(fs.existsSync(path.join(ROOT, '.actor', actorJson.input)));
  });
});
