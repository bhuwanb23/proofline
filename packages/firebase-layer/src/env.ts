/**
 * Typed environment access.
 *
 * Vite exposes only `VITE_`-prefixed vars, and it does so as `string |
 * undefined`. Reading them through one typed module means a missing var is a
 * loud startup error rather than a mysterious runtime `undefined` deep inside
 * the Firebase SDK.
 */

export interface FirebaseEnv {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

interface ImportMetaEnvLike {
  readonly [key: string]: string | boolean | undefined;
}

declare global {
  interface ImportMetaEnv {
    readonly VITE_APPCHECK_DEBUG_TOKEN?: string;
  }
}

function readEnv(): ImportMetaEnvLike {
  // `import.meta.env` is injected by Vite. Guarded so this module can also be
  // imported in a plain Node test without a bundler.
  const meta = import.meta as unknown as { env?: ImportMetaEnvLike };
  return meta.env ?? {};
}

const env = readEnv();

function req(name: string): string {
  const v = env[name];
  if (typeof v !== "string" || v.length === 0) {
    throw new Error(
      `Missing required env var ${name}. Copy .env.example to .env.local and fill it in.`
    );
  }
  return v;
}

function opt(name: string): string | undefined {
  const v = env[name];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export function getFirebaseEnv(): FirebaseEnv {
  return {
    apiKey: req("VITE_FIREBASE_API_KEY"),
    authDomain: req("VITE_FIREBASE_AUTH_DOMAIN"),
    projectId: req("VITE_FIREBASE_PROJECT_ID"),
    storageBucket: req("VITE_FIREBASE_STORAGE_BUCKET"),
    messagingSenderId: req("VITE_FIREBASE_MESSAGING_SENDER_ID"),
    appId: req("VITE_FIREBASE_APP_ID"),
  };
}

export function getDebugToken(): string | undefined {
  // Vite injects arbitrary VITE_* keys at build time; the shared package's
  // ambient ImportMetaEnv type only declares the standard DEV flag.
  // @ts-expect-error VITE_APPCHECK_DEBUG_TOKEN is supplied by Vite.
  const value = import.meta.env?.VITE_APPCHECK_DEBUG_TOKEN;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function getRecaptchaSiteKey(): string | undefined {
  // @ts-expect-error VITE_APPCHECK_RECAPTCHA_SITE_KEY is supplied by Vite.
  const value = import.meta.env.VITE_APPCHECK_RECAPTCHA_SITE_KEY;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Which reCAPTCHA product the site key belongs to (Phase 2.5.1).
 *
 * Defaults to `enterprise`. The migration leaves v3 as an option rather than
 * deleting it so a project that has not yet created an Enterprise key keeps
 * working through a deploy instead of 401ing.
 */
export function getRecaptchaProduct(): "enterprise" | "v3" {
  const raw = opt("VITE_APPCHECK_RECAPTCHA_PRODUCT");
  return raw === "v3" ? "v3" : "enterprise";
}

export function getAppEnv(): "development" | "production" | "test" {
  const raw = opt("VITE_APP_ENV");
  if (raw === "production" || raw === "test") return raw;
  return "development";
}
