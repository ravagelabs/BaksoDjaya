import pgPromise from 'pg-promise'
import { trialMode, currentTenant } from '../lib/tenant.js';

const pgp = pgPromise();

const dbUrl = process.env.DEV_MODE? process.env.DB_URL_DEV : process.env.DB_URL_PROD; 

/** Koneksi utama (schema dari DB_URL). */
export const baseDb = pgp(dbUrl);

// POS live: `db` adalah koneksi biasa. Mode coba gratis: `db` meneruskan setiap pemanggilan
// ke koneksi schema milik pendaftar yang sedang membuat request (lihat trial.js).
const db = trialMode
    ? new Proxy(baseDb, {
        get(target, prop) {
            const client = currentTenant()?.db ?? target;
            const value = Reflect.get(client, prop);
            return typeof value === 'function' ? value.bind(client) : value;
        },
    })
    : baseDb;

export { pgp, dbUrl };

export default db;
