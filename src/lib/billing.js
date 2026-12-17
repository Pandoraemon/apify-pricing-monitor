export const EVENT_PRICING_CHECKED = 'pricing-checked';

export async function chargePricingCheck(actorApi, domainKey, runId = 'local') {
  if (!actorApi || typeof actorApi.charge !== 'function') {
    return { charged: false, reason: 'no_actor_charge_api' };
  }

  const idempotencyKey = `${runId}:${domainKey}`;
  const res = await actorApi.charge({
    eventName: EVENT_PRICING_CHECKED,
    count: 1,
    idempotencyKey
  });

  return {
    charged: true,
    eventName: EVENT_PRICING_CHECKED,
    idempotencyKey,
    limitReached: Boolean(res && res.eventChargeLimitReached)
  };
}
