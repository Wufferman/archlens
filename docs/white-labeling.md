# White labeling

You can rebrand archlens with your own name, logo, favicon and colour scheme without rebuilding.

| Field          | Env var (Docker)       | Build-time (static) var     | Default                 |
| -------------- | ---------------------- | --------------------------- | ----------------------- |
| `name`         | `BRAND_NAME`           | `VITE_BRAND_NAME`           | `archlens`              |
| `logoUrl`      | `BRAND_LOGO_URL`       | `VITE_BRAND_LOGO_URL`       | built-in mark           |
| `faviconUrl`   | `BRAND_FAVICON_URL`    | `VITE_BRAND_FAVICON_URL`    | the logo, else the mark |
| `primaryColor` | `BRAND_PRIMARY_COLOR`  | `VITE_BRAND_PRIMARY_COLOR`  | `#4f46e5`               |
| `poweredBy`    | `BRAND_POWERED_BY`     | `VITE_BRAND_POWERED_BY`     | `true`                  |
| `supportUrl`   | `BRAND_SUPPORT_URL`    | `VITE_BRAND_SUPPORT_URL`    | see below               |
| `supportQrUrl` | `BRAND_SUPPORT_QR_URL` | `VITE_BRAND_SUPPORT_QR_URL` | generated from the link |

`primaryColor` accepts any CSS colour (`#0f766e`, `rgb(...)`, `oklch(...)`). Every accent shade
(buttons, selection, highlights, flow playback) is derived from it automatically, in both light
and dark mode. The C4 element colours stay fixed, because they tell readers what kind of element
they are looking at.

## In the app (admins)

Administrators open **Branding** (on the landscapes page, or in the account menu) and set the name, accent
colour, logo, favicon, support link and "Powered by archlens", with a live preview. Logos and favicons can be
uploaded (PNG, JPEG, GIF, WebP, SVG or ICO, at most 400 kB) or given as an `https://` address. It is stored on
the server (`PUT /api/admin/branding`, admins only; `GET /api/branding` is public so the sign-in page is branded)
and applies to everyone at their next page load. Only what differs from the deployment's branding is stored:
**Reset to the deployment's** goes back to `branding.json` and `BRAND_*`. In the browser demo it is kept in
the browser.

Precedence, lowest first: the built-in defaults, `VITE_BRAND_*`, `branding.json` (`BRAND_*`), then what admins
set in the app.

## The installed app

archlens is installable (a web app manifest, app icons and a service worker). The manifest
follows the branding: `name` (and a `short_name`: the name, or its first word when longer than 12
characters), `primaryColor` as the window colour, and `faviconUrl` / `logoUrl` as an extra icon.
The web Docker image rewrites `manifest.webmanifest` from `BRAND_*` at container start; static
builds take `VITE_BRAND_NAME` and `VITE_BRAND_PRIMARY_COLOR`. To replace the default app icons,
overwrite the PNGs in `icons/` (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png` with the
mark inside the middle 80%, `apple-touch-icon.png` at 180×180); in Docker, mount them over
`/usr/share/nginx/html/icons/`. Browsers read the manifest when the app is installed, so people
who installed it before a rebrand keep the old name until they reinstall.

## The "Buy me a coffee" link

archlens shows a small "☕ Buy me a coffee" link (landscapes footer, demo banner, shortcuts
dialog) and, once, a dismissible card after someone exports or applies an AI sync for the second
time. It opens a PayPal-styled QR code generated from `supportUrl`.

- With the default name it points at the archlens author's PayPal.
- **When you rename the product, it is hidden** unless you set `supportUrl` yourself (any
  `https://` link: your own PayPal, Ko-fi, an internal "say thanks" page…).
- `BRAND_SUPPORT_URL=off` (or `"supportUrl": ""`) hides it everywhere.
- `supportQrUrl` replaces the generated code with your own image.

## Docker Compose

```bash
BRAND_NAME="Acme Architecture" BRAND_PRIMARY_COLOR="#0f766e" docker compose up --build
```

Or put the variables in `.env`. To use your own logo file, mount a folder into the web container
and refer to it relatively:

```yaml
services:
  web:
    volumes:
      - ./my-brand:/usr/share/nginx/html/brand:ro
    environment:
      BRAND_LOGO_URL: brand/logo.svg
      BRAND_FAVICON_URL: brand/favicon.png
```

## Editing branding.json directly

The file sits next to `index.html` and is read on every page load, so a change shows up after a
refresh:

```json
{
  "name": "Acme Architecture",
  "logoUrl": "brand/logo.svg",
  "faviconUrl": "brand/favicon.png",
  "primaryColor": "#0f766e",
  "poweredBy": false
}
```

You can also mount your own file at `/usr/share/nginx/html/branding.json`. When no `BRAND_*`
variable is set, the container leaves it untouched. Precedence: `branding.json` > `VITE_BRAND_*`

> defaults. Invalid values (unknown colours, `javascript:` URLs, names over 60 characters) are
> ignored.

## Static hosting (GitHub Pages)

Set `VITE_BRAND_*` when building, or edit `apps/web/public/branding.json` before `vite build`.
