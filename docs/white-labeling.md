# White labeling

You can rebrand archlens with your own name, logo, favicon and colour scheme without rebuilding.

| Field          | Env var (Docker)      | Build-time (static) var    | Default                 |
| -------------- | --------------------- | -------------------------- | ----------------------- |
| `name`         | `BRAND_NAME`          | `VITE_BRAND_NAME`          | `archlens`              |
| `logoUrl`      | `BRAND_LOGO_URL`      | `VITE_BRAND_LOGO_URL`      | built-in mark           |
| `faviconUrl`   | `BRAND_FAVICON_URL`   | `VITE_BRAND_FAVICON_URL`   | the logo, else the mark |
| `primaryColor` | `BRAND_PRIMARY_COLOR` | `VITE_BRAND_PRIMARY_COLOR` | `#4f46e5`               |
| `poweredBy`    | `BRAND_POWERED_BY`    | `VITE_BRAND_POWERED_BY`    | `true`                  |

`primaryColor` accepts any CSS colour (`#0f766e`, `rgb(...)`, `oklch(...)`). Every accent shade
(buttons, selection, highlights, flow playback) is derived from it automatically, in both light
and dark mode. The C4 element colours stay fixed, because they tell readers what kind of element
they are looking at.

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
