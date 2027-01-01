import crypto from 'node:crypto';

/**
 * Payment provider adapter registry for NET Kitchen.
 * Final Ethiopian online provider selection is pending (Blueprint Section 26).
 * All secrets MUST come from server-side environment variables.
 */

function verifyHmacSha256(rawBody, signature, secret) {
  if (!secret || !signature || typeof rawBody !== 'string') return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const provided = String(signature).replace(/^sha256=/i, '').trim();
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const ADAPTERS = {
  cash: {
    id: 'cash',
    name: 'Cash / Pay at Counter',
    type: 'offline',
    isConfigured: () => true,
    verifyWebhook: () => ({ valid: false, reason: 'Cash does not use webhooks.' }),
    async initiateCheckout({ amount, currency, idempotencyKey }) {
      return {
        provider: 'cash',
        status: 'pending',
        reference: `CASH-${idempotencyKey.slice(0, 12).toUpperCase()}`,
        amount,
        currency,
        message: 'Collect payment at counter or dine-in table.'
      };
    }
  },
  chapa: {
    id: 'chapa',
    name: 'Chapa (Ethiopia)',
    type: 'online',
    envKeys: ['CHAPA_SECRET_KEY', 'CHAPA_WEBHOOK_SECRET'],
    isConfigured: () => Boolean(process.env.CHAPA_SECRET_KEY),
    verifyWebhook(rawBody, headers) {
      const sig = headers['chapa-signature'] || headers['x-chapa-signature'] || '';
      return { valid: verifyHmacSha256(rawBody, sig, process.env.CHAPA_WEBHOOK_SECRET || '') };
    },
    async initiateCheckout() {
      if (!process.env.CHAPA_SECRET_KEY) {
        return { error: 'Chapa is not configured yet. Set CHAPA_SECRET_KEY server-side after provider approval.', code: 'PROVIDER_NOT_CONFIGURED' };
      }
      return { error: 'Chapa live API call awaits merchant account activation and callback URL configuration.', code: 'PROVIDER_PENDING_ACTIVATION' };
    }
  },
  telebirr: {
    id: 'telebirr',
    name: 'Telebirr (Ethiopia)',
    type: 'online',
    envKeys: ['TELEBIRR_APP_ID', 'TELEBIRR_APP_KEY', 'TELEBIRR_PUBLIC_KEY'],
    isConfigured: () => Boolean(process.env.TELEBIRR_APP_ID && process.env.TELEBIRR_APP_KEY),
    verifyWebhook(rawBody, headers) {
      const sig = headers['x-telebirr-signature'] || '';
      return { valid: verifyHmacSha256(rawBody, sig, process.env.TELEBIRR_WEBHOOK_SECRET || '') };
    },
    async initiateCheckout() {
      if (!process.env.TELEBIRR_APP_ID || !process.env.TELEBIRR_APP_KEY) {
        return { error: 'Telebirr is not configured yet. Set TELEBIRR_* credentials server-side after merchant onboarding.', code: 'PROVIDER_NOT_CONFIGURED' };
      }
      return { error: 'Telebirr live API call awaits merchant key verification and notify URL approval.', code: 'PROVIDER_PENDING_ACTIVATION' };
    }
  },
  arifpay: {
    id: 'arifpay',
    name: 'ArifPay (Ethiopia)',
    type: 'online',
    envKeys: ['ARIFPAY_API_KEY', 'ARIFPAY_WEBHOOK_SECRET'],
    isConfigured: () => Boolean(process.env.ARIFPAY_API_KEY),
    verifyWebhook(rawBody, headers) {
      const sig = headers['x-arifpay-signature'] || '';
      return { valid: verifyHmacSha256(rawBody, sig, process.env.ARIFPAY_WEBHOOK_SECRET || '') };
    },
    async initiateCheckout() {
      if (!process.env.ARIFPAY_API_KEY) {
        return { error: 'ArifPay is not configured yet. Set ARIFPAY_API_KEY server-side after provider approval.', code: 'PROVIDER_NOT_CONFIGURED' };
      }
      return { error: 'ArifPay live API call awaits merchant checkout activation.', code: 'PROVIDER_PENDING_ACTIVATION' };
    }
  }
};

export function listPaymentProviders() {
  return Object.values(ADAPTERS).map(a => ({
    id: a.id,
    name: a.name,
    type: a.type,
    configured: a.isConfigured(),
    requiredEnvVars: a.envKeys || []
  }));
}

export function getPaymentAdapter(providerId) {
  return ADAPTERS[String(providerId || '').toLowerCase()] || null;
}

export { verifyHmacSha256 };
