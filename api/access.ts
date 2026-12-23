import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  getActiveSubscriptionId,
  getFirebaseIdentity,
  getFreeUsageTarget,
  PAYMENTS_ENABLED,
  readFreeReadingsRemaining,
  sendJson,
} from './_shared.js';

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return sendJson(response, 405, { error: 'Method not allowed.' });
  }

  try {
    const identity = await getFirebaseIdentity(request);
    // If Stripe cannot verify an existing subscription, don't report the
    // customer as unpaid. The UI will preserve the draft and block checkout.
    const subscriptionId = await getActiveSubscriptionId(request, PAYMENTS_ENABLED);
    const premium = Boolean(subscriptionId);
    const remaining = premium
      ? null
      : Math.max(0, await readFreeReadingsRemaining(getFreeUsageTarget(request, identity, false).keys));
    return sendJson(response, 200, {
      premium,
      paymentsEnabled: PAYMENTS_ENABLED,
      freeRemaining: remaining,
    });
  } catch {
    return sendJson(response, 503, {
      error: 'Membership verification is temporarily unavailable. Please try again.',
    });
  }
}
