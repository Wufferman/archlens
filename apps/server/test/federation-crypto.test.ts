import { describe, expect, it } from 'vitest';
import {
  checkSigned,
  decodeInvite,
  encodeInvite,
  fingerprint,
  loadIdentity,
  newIdentity,
  NonceCache,
  signedHeaders,
} from '../src/federation-crypto';

const PATH = '/api/federation/peer/hello';

describe('signed requests between instances', () => {
  const id = loadIdentity(newIdentity());

  it('accepts a signed request once, behind a path prefix too', () => {
    const body = JSON.stringify({ name: 'Alpha' });
    const h = signedHeaders(id, 'POST', PATH, body);
    const nonces = new NonceCache();
    expect(checkSigned(h, 'POST', `/archlens${PATH}`, body, nonces)).toMatchObject({
      ok: true,
      publicKey: id.publicKey,
    });
    // Replaying the same request is refused.
    expect(checkSigned(h, 'POST', PATH, body, nonces)).toMatchObject({
      ok: false,
      why: 'replayed',
    });
  });

  it('refuses a changed body, method, path, key, or an old request', () => {
    const body = '{"name":"Alpha"}';
    const h = signedHeaders(id, 'POST', PATH, body);
    const check = (headers: Record<string, string>, method = 'POST', path = PATH, b = body) =>
      checkSigned(headers, method, path, b, new NonceCache()).ok;
    expect(check(h, 'POST', PATH, '{"name":"Mallory"}')).toBe(false);
    expect(check(h, 'GET')).toBe(false);
    expect(check(h, 'POST', '/api/federation/peer/bye')).toBe(false);
    const other = loadIdentity(newIdentity());
    expect(check({ ...h, 'x-archlens-key': other.publicKey })).toBe(false);
    const old = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    expect(check({ ...h, 'x-archlens-date': old })).toBe(false);
    expect(check({})).toBe(false);
  });

  it('round-trips an invitation and fingerprints keys', () => {
    const inv = {
      url: 'https://arch.example.com',
      name: 'Alpha',
      publicKey: id.publicKey,
      token: 't'.repeat(43),
      expires: 2_000_000_000,
    };
    expect(decodeInvite(encodeInvite(inv))).toEqual(inv);
    expect(fingerprint(id.publicKey)).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
    expect(() => decodeInvite(encodeInvite({ ...inv, publicKey: 'nope' }))).toThrow(/damaged/);
  });
});
