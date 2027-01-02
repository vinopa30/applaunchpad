// Short-lived sign-ins made from the two store keys. Both take the key's JSON as text (what withKey lends)
// and never put any of it in an error.
import { createPrivateKey, sign } from 'node:crypto';

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

function keyJson(text, fields, name) {
  let key;
  try {
    key = JSON.parse(text);
  } catch {
    throw new Error(`the ${name} key is not JSON`);
  }
  for (const f of fields) if (typeof key?.[f] !== 'string' || key[f] === '') throw new Error(`the ${name} key has no "${f}"`);
  return key;
}

function jwt(header, claims, pem, options, name) {
  const body = `${b64(header)}.${b64(claims)}`;
  try {
    return `${body}.${sign('sha256', Buffer.from(body), { key: createPrivateKey(pem), ...options }).toString('base64url')}`;
  } catch {
    throw new Error(`the ${name} key cannot sign`);
  }
}

const seconds = (now) => Math.floor(now / 1000);

// App Store Connect: the same JSON fastlane takes ({key_id, issuer_id, key}). Good for 15 minutes.
export function appleToken(text, { now = Date.now() } = {}) {
  const key = keyJson(text, ['key_id', 'issuer_id', 'key'], 'App Store Connect');
  return jwt({ alg: 'ES256', kid: key.key_id, typ: 'JWT' },
    { iss: key.issuer_id, iat: seconds(now), exp: seconds(now) + 900, aud: 'appstoreconnect-v1' },
    key.key, { dsaEncoding: 'ieee-p1363' }, 'App Store Connect');
}

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

// The signed request a Google service account trades for a token.
export function googleAssertion(text, scope, { now = Date.now() } = {}) {
  const key = keyJson(text, ['client_email', 'private_key'], 'Google service account');
  return jwt({ alg: 'RS256', typ: 'JWT' },
    { iss: key.client_email, scope, aud: GOOGLE_TOKEN_URL, iat: seconds(now), exp: seconds(now) + 3600 },
    key.private_key, {}, 'Google service account');
}

// Resolves to the access token. Signing in is not a change to an account, so it needs no live gate; it is
// the one POST made outside lib/remote.mjs's write rule, and it goes to one fixed address.
export async function googleToken(text, scope, { fetchImpl = fetch, now } = {}) {
  const assertion = googleAssertion(text, scope, now === undefined ? {} : { now });
  let res;
  try {
    res = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
  } catch (err) {
    throw new Error(`Google sign-in failed (${err.cause?.code ?? err.name})`);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.access_token !== 'string') throw new Error(`Google sign-in answered ${res.status}`);
  return body.access_token;
}
