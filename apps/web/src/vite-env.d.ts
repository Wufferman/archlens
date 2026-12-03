/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEMO_MODE?: string;
  readonly VITE_BRAND_NAME?: string;
  readonly VITE_BRAND_LOGO_URL?: string;
  readonly VITE_BRAND_FAVICON_URL?: string;
  readonly VITE_BRAND_PRIMARY_COLOR?: string;
  readonly VITE_BRAND_POWERED_BY?: string;
  readonly VITE_BRAND_SUPPORT_URL?: string;
  readonly VITE_BRAND_SUPPORT_QR_URL?: string;
}

/** Unique id of this build (see vite.config.ts). */
declare const __BUILD_ID__: string;
