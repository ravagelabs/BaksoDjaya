import { AsyncLocalStorage } from 'node:async_hooks';

// Mode "Coba gratis" (TRIAL_MODE=1, hanya di deployment demo). Tiap pendaftar punya schema
// Postgres sendiri; selama request berjalan, data pendaftar itu ada di sini:
// { schema, db (pg-promise), auth (Better Auth) }. Di POS live store ini selalu kosong.
export const trialMode = process.env.TRIAL_MODE === '1';
export const tenantStore = new AsyncLocalStorage();
export const currentTenant = () => tenantStore.getStore();
