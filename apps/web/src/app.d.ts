// Ambient types for the web app.
declare global {
  /** True in development and in review builds made with DOGPARK_GALLERY=1. Set in vite.config.ts. */
  const __DOGPARK_GALLERY__: boolean;
  namespace App {}
}

export {};
