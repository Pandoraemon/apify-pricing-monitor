import { Actor, log } from 'apify';
import { monitorPricingBatch } from './lib/monitor.js';
import { chargePricingCheck } from './lib/billing.js';

await Actor.init();

try {
  const input = (await Actor.getInput()) || {};
  const targets = Array.isArray(input.targets) ? input.targets : [];

  if (targets.length === 0) {
    throw new Error('Input "targets" must be a non-empty array of SaaS domains or pricing URLs.');
  }

  const env = Actor.getEnv();
  const runId = env.actorRunId || `run_${Date.now()}`;
  let chargedCount = 0;

  log.info(`Extracting structured pricing matrices for ${targets.length} SaaS target(s)...`);

  const { summary } = await monitorPricingBatch(targets, {
    previousFingerprints: input.previousFingerprints || {},
    maxConcurrency: input.maxConcurrency || 5,
    timeoutMs: input.timeoutMs || 9000,
    onResult: async (record) => {
      const { billable, ...datasetRecord } = record;
      await Actor.pushData(datasetRecord);

      if (billable) {
        try {
          const res = await chargePricingCheck(Actor, record.domain, runId);
          if (res.charged) chargedCount += 1;
          if (res.limitReached) {
            log.warning('User max charge limit reached — stopping remaining batch cleanly.');
            return { stop: true };
          }
        } catch (chargeErr) {
          log.warning(`Charge call warning for ${record.domain}: ${chargeErr.message}`);
        }
      }
      return { stop: false };
    }
  });

  const finalSummary = { ...summary, chargedCount };
  await Actor.setValue('SUMMARY', finalSummary);
  log.info('SaaS pricing extraction complete.', finalSummary);
  await Actor.exit();
} catch (err) {
  log.exception(err, 'SaaS pricing extraction failed');
  await Actor.fail(err && err.message ? err.message : String(err));
}
