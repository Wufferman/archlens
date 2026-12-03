// A minimal OpenID Connect provider for the e2e tests: discovery, an authorize page where you
// type the email to "sign in" as, token (with PKCE check) and userinfo. Test use only.
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const PORT = Number(process.env.MOCK_OIDC_PORT ?? 3102);
const ISSUER = `http://localhost:${PORT}`;
const CLIENT_ID = 'archlens-e2e';
const CLIENT_SECRET = 'e2e-secret';
const codes = new Map();
const tokens = new Map();

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const readBody = (req) =>
  new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(new URLSearchParams(data)));
  });

createServer(async (req, res) => {
  const url = new URL(req.url, ISSUER);
  if (url.pathname === '/.well-known/openid-configuration')
    return send(res, 200, {
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      userinfo_endpoint: `${ISSUER}/userinfo`,
    });

  if (url.pathname === '/authorize' && req.method === 'GET') {
    const q = url.searchParams;
    if (q.get('client_id') !== CLIENT_ID || q.get('code_challenge_method') !== 'S256')
      return send(res, 400, 'bad request', 'text/plain');
    const hidden = ['redirect_uri', 'state', 'code_challenge']
      .map((k) => `<input type="hidden" name="${k}" value="${esc(q.get(k) ?? '')}">`)
      .join('');
    return send(
      res,
      200,
      `<!doctype html><title>Mock IdP</title><body style="font-family:sans-serif;padding:40px">
       <h1>Mock IdP</h1><form method="post" action="/authorize">${hidden}
       <label>Email <input name="email" aria-label="IdP email"></label>
       <button type="submit">Approve</button>
       <button type="submit" name="deny" value="1">Deny</button></form></body>`,
      'text/html',
    );
  }

  if (url.pathname === '/authorize' && req.method === 'POST') {
    const f = await readBody(req);
    const back = new URL(f.get('redirect_uri'));
    back.searchParams.set('state', f.get('state') ?? '');
    if (f.get('deny')) back.searchParams.set('error', 'access_denied');
    else {
      const code = randomBytes(12).toString('hex');
      codes.set(code, { email: f.get('email'), challenge: f.get('code_challenge') });
      back.searchParams.set('code', code);
    }
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }

  if (url.pathname === '/token' && req.method === 'POST') {
    const f = await readBody(req);
    const entry = codes.get(f.get('code') ?? '');
    codes.delete(f.get('code') ?? '');
    const challenge = createHash('sha256')
      .update(f.get('code_verifier') ?? '')
      .digest('base64url');
    if (!entry || entry.challenge !== challenge || f.get('client_secret') !== CLIENT_SECRET)
      return send(res, 400, { error: 'invalid_grant' });
    const token = randomBytes(16).toString('hex');
    tokens.set(token, entry.email);
    return send(res, 200, { access_token: token, token_type: 'Bearer' });
  }

  if (url.pathname === '/userinfo') {
    const email = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (!email) return send(res, 401, { error: 'invalid_token' });
    const name = email
      .split('@')[0]
      .split('.')
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(' ');
    return send(res, 200, { sub: `mock-${email}`, email, email_verified: true, name });
  }
  if (url.pathname === '/health') return send(res, 200, { ok: true });
  return send(res, 404, { error: 'not_found' });
}).listen(PORT, () => console.log(`mock OIDC provider on ${ISSUER}`));
