/**
 * Branding that administrators set in the app (Settings → Branding): name, logo, favicon, colour and the
 * support link. It is a layer over the deployment's branding.json / BRAND_* variables, served to everyone
 * (the sign-in page shows it too) and changed by admins only. Images may be uploaded as data URLs.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ModelError } from '@archlens/model';
import type { Access } from './access';

const KEY = 'branding';
const IMAGE =
  /^data:image\/(png|jpeg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;
const asset = z
  .string()
  .trim()
  .max(600_000)
  .refine(
    (u) => u === '' || IMAGE.test(u) || (u.length <= 2048 && /^(https:\/\/|\/)[^\s"'<>]*$/.test(u)),
    'Use an https:// address, a path starting with /, or upload an image (PNG, JPEG, GIF, WebP, SVG or ICO, at most 400 kB)',
  );

export const BrandingInputSchema = z
  .object({
    name: z.string().trim().max(60, 'The name is at most 60 characters').optional(),
    logoUrl: asset.optional(),
    faviconUrl: asset.optional(),
    primaryColor: z
      .string()
      .trim()
      .refine(
        (c) => c === '' || /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c),
        'The colour is a hex colour such as #4f46e5',
      )
      .optional(),
    poweredBy: z.boolean().optional(),
    supportUrl: z
      .string()
      .trim()
      .max(2048)
      .refine((u) => u === '' || /^https:\/\/\S+$/.test(u), 'The support link starts with https://')
      .optional(),
  })
  .strict();
export type BrandingInput = z.infer<typeof BrandingInputSchema>;

/** Drops empty values: an empty field falls back to the deployment's branding. */
function clean(b: BrandingInput): BrandingInput {
  return Object.fromEntries(
    Object.entries(b).filter(([, v]) => v !== '' && v !== undefined),
  ) as BrandingInput;
}

export function registerBranding(app: FastifyInstance, access: Access) {
  const get = async () => ((await access.getSetting(KEY)) as BrandingInput | undefined) ?? {};
  // Public: the sign-in page is branded too. permissionFor lets it through.
  app.get('/api/branding', async (_req, reply) => {
    reply.header('cache-control', 'no-cache');
    return get();
  });
  app.put('/api/admin/branding', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const parsed = BrandingInputSchema.safeParse(req.body ?? {});
    if (!parsed.success)
      throw new ModelError(
        'VALIDATION',
        parsed.error.issues
          .map((i) => `${i.path.join('.') || 'branding'}: ${i.message}`)
          .join('; '),
      );
    const next = clean(parsed.data);
    await access.putSetting(KEY, next);
    req.log.info({ fields: Object.keys(next) }, 'branding changed');
    return next;
  });
}
