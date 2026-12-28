import { describe, expect, it } from 'vitest';
import { MemoryRepository } from '@archlens/storage/node';
import { buildApp } from '../src/app';
import { permissionFor } from '../src/access';

async function setup() {
  const repo = new MemoryRepository({ driver: 'memory' });
  await repo.migrate();
  const built = buildApp(repo, {});
  await built.app.ready();
  return built.app;
}

describe('branding set in the app', () => {
  it('is public to read and needs an admin to change', () => {
    expect(permissionFor('GET', '/api/branding')).toBeNull();
    expect(permissionFor('PUT', '/api/admin/branding')).toBe('admin');
  });

  it('stores the fields that are set, accepts uploaded images and refuses bad values', async () => {
    const app = await setup();
    expect((await app.inject({ url: '/api/branding' })).json()).toEqual({});
    const logo = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/branding',
      payload: {
        name: 'Acme Atlas',
        primaryColor: '#0f766e',
        logoUrl: logo,
        faviconUrl: '',
        poweredBy: false,
      },
    });
    expect(put.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/branding' })).json()).toEqual({
      name: 'Acme Atlas',
      primaryColor: '#0f766e',
      logoUrl: logo,
      poweredBy: false,
    });
    for (const bad of [
      { logoUrl: 'javascript:alert(1)' },
      { logoUrl: 'data:text/html;base64,PGI+' },
      { primaryColor: 'red; background: url(x)' },
      { supportUrl: 'http://insecure.example' },
      { name: 'x'.repeat(61) },
      { other: 1 },
    ]) {
      const r = await app.inject({ method: 'PUT', url: '/api/admin/branding', payload: bad });
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await app.inject({ url: '/api/branding' })).json().name).toBe('Acme Atlas');
    await app.close();
  });
});
