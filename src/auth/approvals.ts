import type { RememberConsentOptions } from '@cloudflare/workers-oauth-provider';

export const CONSENT_REMEMBER_DAYS = 30;

let cachedConsent: { secret: string; origin: string; options: RememberConsentOptions } | undefined;

export async function rememberedConsent(
  secret: string,
  origin: string,
): Promise<RememberConsentOptions> {
  if (cachedConsent && cachedConsent.secret === secret && cachedConsent.origin === origin)
    return cachedConsent.options;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveBits',
  ]);
  // A separate signing key per origin and purpose; rotating Google credentials invalidates approvals.
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(origin),
      info: encoder.encode('contamcp/remembered-consent/v1'),
    },
    key,
    256,
  );
  const options: RememberConsentOptions = {
    secret: Array.from(new Uint8Array(derived), (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    ),
    maxAgeSeconds: CONSENT_REMEMBER_DAYS * 86_400,
  };
  cachedConsent = { secret, origin, options };
  return options;
}
