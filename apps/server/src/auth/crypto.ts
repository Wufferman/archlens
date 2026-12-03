import {
  createHash,
  createHmac,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );

export const b64url = (b: Buffer) => b.toString('base64url');

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---------------------------------------------------------------------------------------------
// Signed values (sessions, OAuth state): base64url(JSON) "." base64url(HMAC-SHA256)

export function sign(payload: object, secret: Buffer): string {
  const body = b64url(Buffer.from(JSON.stringify(payload)));
  const mac = b64url(createHmac('sha256', secret).update(body).digest());
  return `${body}.${mac}`;
}

/** Verify and decode; null when tampered with, malformed or past its `exp` (seconds). */
export function unsign<T extends { exp: number }>(
  value: string | undefined,
  secret: Buffer,
  now = Date.now(),
): T | null {
  if (!value) return null;
  const dot = value.indexOf('.');
  if (dot < 1) return null;
  const body = value.slice(0, dot);
  const mac = b64url(createHmac('sha256', secret).update(body).digest());
  if (!safeEqual(mac, value.slice(dot + 1))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    return typeof data.exp === 'number' && data.exp * 1000 > now ? data : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Passwords: scrypt$N$r$p$salt$hash (base64url)

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, KEYLEN, {
    N,
    r: R,
    p: P,
    maxmem: MAXMEM,
  });
  return `scrypt$${N}$${R}$${P}$${b64url(salt)}$${b64url(key)}`;
}

/** A well-formed hash of a random password, so unknown users cost as much as known ones. */
let dummyHash: Promise<string> | undefined;

export async function verifyPassword(password: string, hash: string | undefined): Promise<boolean> {
  const stored = hash ?? (await (dummyHash ??= hashPassword(randomBytes(16).toString('hex'))));
  const [scheme, n, r, p, saltS, keyS] = stored.split('$');
  if (scheme !== 'scrypt' || !saltS || !keyS) return false;
  const expected = Buffer.from(keyS, 'base64url');
  const opts = { N: Number(n), r: Number(r), p: Number(p), maxmem: MAXMEM };
  if (!(
    opts.N > 1 &&
    opts.N <= 2 ** 20 &&
    opts.r > 0 &&
    opts.r <= 32 &&
    opts.p > 0 &&
    opts.p <= 16
  ))
    return false;
  let key: Buffer;
  try {
    key = await scrypt(
      password.normalize('NFKC'),
      Buffer.from(saltS, 'base64url'),
      expected.length,
      opts,
    );
  } catch {
    return false;
  }
  return timingSafeEqual(key, expected) && hash !== undefined;
}

// ---------------------------------------------------------------------------------------------
// PKCE (RFC 7636)

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export const randomToken = (bytes = 24) => b64url(randomBytes(bytes));
