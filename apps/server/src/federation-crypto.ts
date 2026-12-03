import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from 'node:crypto';
import { ModelError } from '@archlens/model';

/**
 * The cryptography of instance connections (version 2): every archlens instance has an Ed25519
 * key pair. An invitation carries the inviter's public key and a one-time token; every call
 * between connected instances is signed with the caller's private key.
 */

export const INVITE_PREFIX = 'archlens-invite-2.';
/** Signed requests older or newer than this are refused (clock skew allowance). */
export const MAX_SKEW_MS = 5 * 60 * 1000;
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

export function sameText(a: string, b: string) {
  if (!a || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export interface Identity {
  privateKey: KeyObject;
  /** The public key, SPKI DER as base64url: what other instances store and pin. */
  publicKey: string;
}

/** Stored as a setting: the private key in PKCS#8 DER, base64url. */
export interface StoredIdentity {
  privateKey: string;
  publicKey: string;
  createdAt: string;
}

export function newIdentity(): StoredIdentity {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    createdAt: new Date().toISOString(),
  };
}

export function loadIdentity(s: StoredIdentity): Identity {
  return {
    privateKey: createPrivateKey({
      key: Buffer.from(s.privateKey, 'base64url'),
      format: 'der',
      type: 'pkcs8',
    }),
    publicKey: s.publicKey,
  };
}

function publicKeyObject(b64: string): KeyObject {
  const key = createPublicKey({ key: Buffer.from(b64, 'base64url'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('not ed25519');
  return key;
}

export function isPublicKey(b64: unknown): b64 is string {
  if (typeof b64 !== 'string' || b64.length > 200) return false;
  try {
    publicKeyObject(b64);
    return true;
  } catch {
    return false;
  }
}

/** A short, human-comparable fingerprint of a public key ("AB12-CD34-EF56-7890"). */
export function fingerprint(publicKey: string): string {
  return (
    sha256(Buffer.from(publicKey, 'base64url'))
      .slice(0, 16)
      .toUpperCase()
      .match(/.{4}/g)
      ?.join('-') ?? ''
  );
}

export const signText = (id: Identity, text: string) =>
  sign(null, Buffer.from(text), id.privateKey).toString('base64url');

export function verifyText(publicKey: string, text: string, signature: string): boolean {
  try {
    return verify(
      null,
      Buffer.from(text),
      publicKeyObject(publicKey),
      Buffer.from(signature, 'base64url'),
    );
  } catch {
    return false;
  }
}

// ---- invitations --------------------------------------------------------------------------------

export interface Invite {
  url: string;
  name: string;
  publicKey: string;
  token: string;
  /** Expiry, epoch seconds. */
  expires: number;
}

export const newToken = () => randomBytes(32).toString('base64url');

export function encodeInvite(i: Invite): string {
  return (
    INVITE_PREFIX +
    Buffer.from(
      JSON.stringify({ v: 2, u: i.url, n: i.name, k: i.publicKey, t: i.token, e: i.expires }),
    ).toString('base64url')
  );
}

export function decodeInvite(text: string): Invite {
  const trimmed = text.trim();
  if (!trimmed.startsWith(INVITE_PREFIX))
    throw new ModelError('VALIDATION', 'That is not an archlens invitation');
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(Buffer.from(trimmed.slice(INVITE_PREFIX.length), 'base64url').toString('utf8'));
  } catch {
    throw new ModelError('VALIDATION', 'The invitation is damaged (copy all of it)');
  }
  try {
    const url = new URL(String(j.u));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    if (!isPublicKey(j.k)) throw new Error('key');
    if (typeof j.t !== 'string' || j.t.length < 32) throw new Error('token');
    if (typeof j.e !== 'number') throw new Error('expiry');
    return {
      url: url.toString().replace(/\/+$/, ''),
      name: String(j.n ?? 'archlens').slice(0, 200),
      publicKey: j.k,
      token: j.t,
      expires: j.e,
    };
  } catch {
    throw new ModelError('VALIDATION', 'The invitation is damaged (copy all of it)');
  }
}

/** What we store while an invitation is unused (in Peer.ourSecretHash). */
export const inviteMarker = (token: string, expires: number) =>
  `invite:${sha256(token)}:${expires}`;

export function parseInviteMarker(marker: string): { hash: string; expires: number } | null {
  const m = /^invite:([0-9a-f]{64}):(\d+)$/.exec(marker);
  return m ? { hash: m[1]!, expires: Number(m[2]) } : null;
}

// ---- signed requests ----------------------------------------------------------------------------

export const H_KEY = 'x-archlens-key';
export const H_DATE = 'x-archlens-date';
export const H_NONCE = 'x-archlens-nonce';
export const H_SIG = 'x-archlens-signature';

/**
 * What is signed: the method, the path from `/api/federation/peer/` on (so a reverse proxy that
 * mounts archlens under a prefix does not break it), the time, a nonce and the body's hash.
 */
export function canonical(method: string, path: string, date: string, nonce: string, body: string) {
  const i = path.indexOf('/api/federation/peer/');
  return [
    'archlens-v2',
    method.toUpperCase(),
    i >= 0 ? path.slice(i) : path,
    date,
    nonce,
    sha256(body),
  ].join('\n');
}

export function signedHeaders(id: Identity, method: string, path: string, body: string) {
  const date = new Date().toISOString();
  const nonce = randomBytes(16).toString('base64url');
  return {
    [H_KEY]: id.publicKey,
    [H_DATE]: date,
    [H_NONCE]: nonce,
    [H_SIG]: signText(id, canonical(method, path, date, nonce, body)),
  };
}

/** Remembers nonces for the skew window, so a captured request cannot be replayed. */
export class NonceCache {
  private seen = new Map<string, number>();
  /** false: seen before. */
  use(nonce: string): boolean {
    const now = Date.now();
    if (this.seen.size > 10_000)
      for (const [n, t] of this.seen) if (now - t > 2 * MAX_SKEW_MS) this.seen.delete(n);
    if (this.seen.has(nonce)) return false;
    this.seen.set(nonce, now);
    return true;
  }
}

export interface SignedRequest {
  publicKey: string;
  ok: boolean;
  why?: string;
}

/** Checks a signed request's headers (the caller then checks the key belongs to a peer). */
export function checkSigned(
  headers: Record<string, string | string[] | undefined>,
  method: string,
  path: string,
  body: string,
  nonces: NonceCache,
): SignedRequest {
  const h = (n: string) => {
    const v = headers[n];
    return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  };
  const publicKey = h(H_KEY);
  const date = h(H_DATE);
  const nonce = h(H_NONCE);
  const sig = h(H_SIG);
  if (!publicKey || !date || !nonce || !sig) return { publicKey, ok: false, why: 'not signed' };
  const t = Date.parse(date);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > MAX_SKEW_MS)
    return { publicKey, ok: false, why: 'clock skew or old request' };
  if (!verifyText(publicKey, canonical(method, path, date, nonce, body), sig))
    return { publicKey, ok: false, why: 'bad signature' };
  if (!nonces.use(`${publicKey}:${nonce}`)) return { publicKey, ok: false, why: 'replayed' };
  return { publicKey, ok: true };
}
