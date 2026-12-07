/**
 * Mode "Coba gratis" (aktif hanya bila TRIAL_MODE=1, dipakai di deployment demo, BUKAN di POS live).
 *
 * - Tiap pendaftar mendapat schema Postgres sendiri (trial_xxxxxxxxxx) berisi semua tabel POS yang
 *   masih kosong + akun owner. Banyak pendaftar bisa mencoba bersamaan tanpa saling melihat data.
 * - Schema pendaftar dikenali dari cookie `rw_coba` (ditandatangani dengan BETTER_AUTH_SECRET).
 *   Selama request berjalan, `db` (pg-promise) dan Better Auth diarahkan ke schema itu.
 * - Login: halaman login biasa (email + password). Dari landing page: POST /trial/start atau
 *   /trial/login -> kode sekali pakai -> GET /trial/masuk?kode=... -> langsung masuk.
 * - Setelah TRIAL_MINUTES (default 14 hari) akses dikunci; data disimpan TRIAL_KEEP_DAYS hari
 *   (default 7), lalu schema dihapus otomatis.
 * - Daftar pendaftar: GET /trial/admin?key=<TRIAL_ADMIN_KEY>
 */
import express from 'express';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { baseDb, pgp, dbUrl } from './db/db.js';
import { buatAuth } from './auth.js';
import { currentTenant, tenantStore } from './lib/tenant.js';

const num = (v, d) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const TRIAL_MINUTES = num(process.env.TRIAL_MINUTES, 14 * 24 * 60);
const KEEP_DAYS = num(process.env.TRIAL_KEEP_DAYS, 7);
const POOL_SIZE = num(process.env.TRIAL_POOL_SIZE, 2);
const MAX_ACTIVE = num(process.env.TRIAL_MAX_ACTIVE, 200);
const MAX_PER_IP = num(process.env.TRIAL_MAX_PER_IP, 5);
const ADMIN_KEY = process.env.TRIAL_ADMIN_KEY || '';
const SECRET = process.env.BETTER_AUTH_SECRET || 'dev-secret';
const COOKIE = 'rw_coba';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SQL_SKEMA = ['db/init/01-better-auth.sql', 'db/init/02-schema.sql', 'db/migrations/001_redesign.sql']
    .map((f) => new pgp.QueryFile(path.join(ROOT, f), { minify: false }));

/** Hanya nama dengan pola ini yang boleh dibuat/dihapus: schema live tidak akan pernah cocok. */
const SCHEMA_RE = /^trial_[0-9a-f]{10}$/;
const assertSchema = (s) => { if (!SCHEMA_RE.test(s)) throw new Error(`Nama schema trial tidak valid: ${s}`); };

// ---------- koneksi per schema ----------
const tenants = new Map(); // schema -> { schema, db, auth, handler, pool, lastUsed }
function tenantFor(schema) {
    assertSchema(schema);
    let t = tenants.get(schema);
    if (!t) {
        const opsi = { connectionString: dbUrl, options: `-c search_path=${schema}`, max: 2 };
        const pool = new pg.Pool(opsi);
        const auth = buatAuth(pool);
        t = { schema, db: pgp(opsi), auth, handler: toNodeHandler(auth), pool };
        tenants.set(schema, t);
    }
    t.lastUsed = Date.now();
    return t;
}
async function tutupTenant(schema) {
    const t = tenants.get(schema);
    tenants.delete(schema);
    if (!t) return;
    await t.db.$pool.end().catch(() => {});
    await t.pool.end().catch(() => {});
}

// ---------- registry ----------
async function siapkanRegistry() {
    // Tabel Better Auth di schema utama (tidak dipakai pendaftar, hanya supaya instance auth bawaan tidak mengeluh)
    const adaUser = await baseDb.one(`SELECT to_regclass('"user"') IS NOT NULL AS ada`);
    if (!adaUser.ada) await baseDb.none(SQL_SKEMA[0]);
    await baseDb.none(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS role text DEFAULT 'user'`);
    await baseDb.none(`
        CREATE TABLE IF NOT EXISTS trial_registry (
            schema_name  TEXT PRIMARY KEY,
            status       TEXT NOT NULL,
            created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
            claimed_at   TIMESTAMPTZ,
            expires_at   TIMESTAMPTZ,
            ip           TEXT,
            email        TEXT,
            nama         TEXT,
            nama_usaha   TEXT,
            no_hp        TEXT
        )`);
    await baseDb.none(`CREATE UNIQUE INDEX IF NOT EXISTS trial_registry_email_key ON trial_registry (lower(email)) WHERE email IS NOT NULL`);
}

const cacheAktif = new Map(); // schema -> Date habis
async function masaAktif(schema) {
    if (cacheAktif.has(schema)) return cacheAktif.get(schema);
    const row = await baseDb.oneOrNone(`SELECT expires_at FROM trial_registry WHERE schema_name = $1 AND status = 'active'`, [schema]);
    const exp = row?.expires_at ?? null;
    if (exp) cacheAktif.set(schema, exp);
    return exp;
}

// ---------- menyiapkan schema ----------
async function isiSchema(schema) {
    // Koneksi sementara khusus penyiapan (Better Auth baru dibuat setelah tabelnya ada)
    const db = pgp({ connectionString: dbUrl, options: `-c search_path=${schema}`, max: 1 });
    try {
    await db.tx(async (tx) => {
        for (const q of SQL_SKEMA) {
            if (q.error) throw q.error;
            await tx.none(q);
        }
        // Akun owner sementara: email, nama & password diganti saat pendaftar mengklaim schema ini
        const id = randomUUID();
        await tx.none(`INSERT INTO "user" (id, name, email, "emailVerified", role, "createdAt", "updatedAt")
                       VALUES ($1, 'Owner Demo', $2, true, 'owner', now(), now())`, [id, `${id}@coba.local`]);
        await tx.none(`INSERT INTO account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
                       VALUES ($1, $2, 'credential', $2, $3, now(), now())`, [randomUUID(), id, await hashPassword(randomBytes(24).toString('hex'))]);
        await tx.none(`INSERT INTO customer (name, telp, type) VALUES ('Pelanggan Umum', NULL, 'dine_in')`);
    });
    } finally {
        await db.$pool.end().catch(() => {});
    }
}

async function hapusSchema(schema) {
    assertSchema(schema);
    cacheAktif.delete(schema);
    await tutupTenant(schema);
    await baseDb.none(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await baseDb.none(`DELETE FROM trial_registry WHERE schema_name = $1`, [schema]);
}

async function siapkanSatu() {
    const schema = `trial_${randomBytes(5).toString('hex')}`;
    await baseDb.none(`INSERT INTO trial_registry (schema_name, status) VALUES ($1, 'preparing')`, [schema]);
    try {
        await baseDb.none(`CREATE SCHEMA "${schema}"`);
        await isiSchema(schema);
        await baseDb.none(`UPDATE trial_registry SET status = 'ready' WHERE schema_name = $1`, [schema]);
        return schema;
    } catch (err) {
        await hapusSchema(schema).catch(() => {});
        throw err;
    }
}

let antrian = Promise.resolve();
const berurutan = (fn) => { const p = antrian.then(fn, fn); antrian = p.catch(() => {}); return p; };

let mengisi = false;
async function isiPool() {
    if (mengisi) return;
    mengisi = true;
    try {
        for (;;) {
            const { n } = await baseDb.one(`SELECT count(*)::int AS n FROM trial_registry WHERE status IN ('ready', 'preparing')`);
            if (n >= POOL_SIZE) break;
            await berurutan(siapkanSatu);
        }
    } catch (err) {
        console.error('[trial] gagal menyiapkan pool:', err);
    } finally {
        mengisi = false;
    }
}

async function klaim(ip, d) {
    return baseDb.oneOrNone(`
        UPDATE trial_registry
           SET status = 'active', claimed_at = now(), expires_at = now() + make_interval(mins => $1::int), ip = $2,
               email = $3, nama = $4, nama_usaha = $5, no_hp = $6
         WHERE schema_name = (SELECT schema_name FROM trial_registry WHERE status = 'ready'
                               ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING schema_name, expires_at`, [TRIAL_MINUTES, ip, d.email, d.nama, d.namaUsaha, d.noHp]);
}

/** Schema mana yang punya akun dengan email ini (owner pendaftar, atau karyawan yang dibuat owner). */
async function cariSchema(email) {
    const owner = await baseDb.oneOrNone(
        `SELECT schema_name, status, expires_at FROM trial_registry WHERE lower(email) = $1 AND status IN ('active', 'expired')`, [email]);
    if (owner) return owner;
    const semua = (await baseDb.any(`SELECT schema_name, status, expires_at FROM trial_registry WHERE status IN ('active', 'expired')`))
        .filter((r) => SCHEMA_RE.test(r.schema_name));
    if (!semua.length) return null;
    const sql = semua.map((r) => `SELECT '${r.schema_name}' AS schema_name FROM "${r.schema_name}"."user" WHERE lower(email) = $1`).join(' UNION ALL ');
    const hit = await baseDb.oneOrNone(`${sql} LIMIT 1`, [email]);
    return hit ? semua.find((r) => r.schema_name === hit.schema_name) : null;
}

// ---------- pembersihan ----------
async function bersihkan() {
    try {
        const dikunci = await baseDb.any(`UPDATE trial_registry SET status = 'expired' WHERE status = 'active' AND expires_at < now() RETURNING schema_name`);
        for (const { schema_name } of dikunci) {
            cacheAktif.delete(schema_name);
            await tutupTenant(schema_name);
            console.log(`[trial] ${schema_name} dikunci (masa coba habis), data disimpan ${KEEP_DAYS} hari`);
        }
        const hapus = await baseDb.any(`
            SELECT schema_name FROM trial_registry
             WHERE (status = 'expired' AND expires_at < now() - make_interval(days => $1::int))
                OR (status = 'preparing' AND created_at < now() - interval '10 minutes')`, [KEEP_DAYS]);
        for (const { schema_name } of hapus) {
            if (!SCHEMA_RE.test(schema_name)) continue;
            await hapusSchema(schema_name).catch((err) => console.error(`[trial] gagal menghapus ${schema_name}:`, err));
            console.log(`[trial] ${schema_name} dihapus`);
        }
        for (const [schema, t] of tenants) if (Date.now() - t.lastUsed > 5 * 60_000) await tutupTenant(schema);
    } catch (err) {
        console.error('[trial] pembersihan gagal:', err);
    }
}

// ---------- cookie penanda schema ----------
const tanda = (schema) => createHmac('sha256', SECRET).update(schema).digest('base64url').slice(0, 32);
function bacaCookie(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || '');
    if (!m) return null;
    const [schema, sig] = decodeURIComponent(m[1]).split('.');
    if (!schema || !sig || !SCHEMA_RE.test(schema)) return null;
    const a = Buffer.from(sig), b = Buffer.from(tanda(schema));
    return a.length === b.length && timingSafeEqual(a, b) ? schema : null;
}
function pasangCookie(req, res, schema, habis) {
    res.cookie(COOKIE, `${schema}.${tanda(schema)}`, {
        httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/',
        expires: new Date(habis.getTime() + KEEP_DAYS * 86400_000),
    });
}
const hapusCookie = (res) => res.clearCookie(COOKIE, { path: '/' });

// ---------- kode sekali pakai (landing page -> POS) ----------
const kodeMasuk = new Map(); // kode -> { schema, email, password, berlaku }
function buatKode(data) {
    const now = Date.now();
    for (const [k, v] of kodeMasuk) if (v.berlaku < now) kodeMasuk.delete(k);
    const kode = randomBytes(24).toString('hex');
    kodeMasuk.set(kode, { ...data, berlaku: now + 2 * 60_000 });
    return kode;
}

// ---------- HTTP ----------
const habisMsg = `Masa coba gratis Anda sudah habis. Data masih kami simpan ${KEEP_DAYS} hari; hubungi kami untuk berlangganan.`;
// Rute data POS: wajib punya schema pendaftar
const RUTE_DATA = /^\/(products|bills|customers|shifts|modifiers|tables|expenses|reports|events|uploads)(\/|$)/;

async function middlewareTenant(req, res, next) {
    try {
        const schema = bacaCookie(req);
        const butuh = RUTE_DATA.test(req.path);
        if (schema) {
            const exp = await masaAktif(schema);
            if (exp && exp.getTime() > Date.now()) return tenantStore.run(tenantFor(schema), next);
            hapusCookie(res);
            if (butuh) return res.status(401).json({ error: habisMsg, trialExpired: true });
            return next();
        }
        if (butuh) return res.status(401).json({ error: 'Silakan masuk dulu.' });
        return next();
    } catch (err) {
        console.error('[trial] middleware:', err);
        return res.status(503).json({ error: 'Demo belum siap. Silakan coba lagi sebentar.' });
    }
}

/** Masuk ke Better Auth milik schema, lalu teruskan cookie sesi + cookie penanda schema ke browser. */
async function masukKeSchema(req, res, schema, email, password, habis) {
    const t = tenantFor(schema);
    const headers = fromNodeHeaders(req.headers);
    headers.set('origin', process.env.PROD_URL || headers.get('origin') || '');
    const r = await t.auth.api.signInEmail({ body: { email, password }, headers, asResponse: true });
    if (r.ok) {
        for (const c of r.headers.getSetCookie()) res.append('Set-Cookie', c);
        pasangCookie(req, res, schema, habis);
    }
    return r;
}

const daftarCek = (b) => {
    const s = (v) => (typeof v === 'string' ? v.trim() : '');
    const d = { nama: s(b.nama), namaUsaha: s(b.namaUsaha || b.namaBengkel), noHp: s(b.noHp), email: s(b.email).toLowerCase(), password: typeof b.password === 'string' ? b.password : '' };
    if (d.nama.length < 2 || d.nama.length > 80) return [null, 'Isi nama Anda.'];
    if (d.namaUsaha.length < 2 || d.namaUsaha.length > 100) return [null, 'Isi nama usaha Anda.'];
    if (!/^[0-9+\-\s]{8,20}$/.test(d.noHp)) return [null, 'Isi nomor WhatsApp yang valid.'];
    if (!/^\S+@\S+\.\S+$/.test(d.email) || d.email.length > 120) return [null, 'Isi email yang valid.'];
    if (d.password.length < 8 || Buffer.byteLength(d.password) > 72) return [null, 'Password minimal 8 karakter.'];
    return [d, null];
};

async function mulai(req, res) {
    const [d, galat] = daftarCek(req.body ?? {});
    if (galat) return res.status(400).json({ error: galat });
    const ip = req.ip || 'unknown';
    try {
        if (await baseDb.oneOrNone(`SELECT 1 FROM trial_registry WHERE lower(email) = $1`, [d.email])) {
            return res.status(409).json({ error: 'Email ini sudah terdaftar. Silakan masuk dengan email dan password Anda.' });
        }
        const { aktif, perIp } = await baseDb.one(`
            SELECT count(*) FILTER (WHERE status = 'active' AND expires_at > now())::int AS aktif,
                   count(*) FILTER (WHERE ip = $1 AND claimed_at > now() - interval '1 hour')::int AS "perIp"
              FROM trial_registry`, [ip]);
        if (perIp >= MAX_PER_IP) return res.status(429).json({ error: 'Terlalu banyak pendaftaran dari perangkat ini. Coba lagi nanti.' });
        if (aktif >= MAX_ACTIVE) return res.status(503).json({ error: 'Kuota demo sedang penuh. Silakan hubungi kami.' });

        let k = await klaim(ip, d);
        if (!k) { await berurutan(siapkanSatu); k = await klaim(ip, d); }
        void isiPool();
        if (!k) return res.status(503).json({ error: 'Demo belum siap. Silakan coba lagi sebentar.' });

        const t = tenantFor(k.schema_name);
        await t.db.tx(async (tx) => {
            const owner = await tx.one(`SELECT id FROM "user" WHERE role = 'owner' ORDER BY "createdAt" LIMIT 1`);
            await tx.none(`UPDATE "user" SET email = $1, name = $2, "updatedAt" = now() WHERE id = $3`, [d.email, d.nama, owner.id]);
            await tx.none(`UPDATE account SET password = $1, "updatedAt" = now() WHERE "userId" = $2 AND "providerId" = 'credential'`, [await hashPassword(d.password), owner.id]);
        });
        cacheAktif.set(k.schema_name, k.expires_at);
        console.log(`[trial] ${k.schema_name} didaftarkan oleh ${d.email} (${d.namaUsaha}), habis ${k.expires_at.toISOString()}`);
        return res.json({ ok: true, expiresAt: k.expires_at.toISOString(), kode: buatKode({ schema: k.schema_name, email: d.email, password: d.password }) });
    } catch (err) {
        if (String(err).includes('trial_registry_email_key')) {
            return res.status(409).json({ error: 'Email ini sudah terdaftar. Silakan masuk dengan email dan password Anda.' });
        }
        console.error('[trial] start:', err);
        return res.status(500).json({ error: 'Demo belum berhasil disiapkan. Silakan coba lagi.' });
    }
}

/** Login dari landing page: cek email + password, lalu beri kode sekali pakai. */
async function loginLanding(req, res) {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const salah = () => res.status(401).json({ error: 'Email atau password salah' });
    if (!email || !password) return res.status(400).json({ error: 'Email dan password wajib diisi' });
    try {
        const f = await cariSchema(email);
        if (!f) return salah();
        const t = tenantFor(f.schema_name);
        const akun = await t.db.oneOrNone(`
            SELECT a.password FROM "user" u JOIN account a ON a."userId" = u.id AND a."providerId" = 'credential'
             WHERE lower(u.email) = $1`, [email]);
        if (!akun?.password || !(await verifyPassword({ hash: akun.password, password }))) return salah();
        if (f.status !== 'active' || f.expires_at.getTime() <= Date.now()) return res.status(401).json({ error: habisMsg, trialExpired: true });
        return res.json({ ok: true, kode: buatKode({ schema: f.schema_name, email, password }) });
    } catch (err) {
        console.error('[trial] login landing:', err);
        return res.status(503).json({ error: 'Belum bisa masuk. Silakan coba lagi.' });
    }
}

/** GET /trial/masuk?kode=... : dari landing page, langsung masuk ke POS. */
async function serahTerima(req, res) {
    const kode = String(req.query.kode ?? '');
    const data = kodeMasuk.get(kode);
    kodeMasuk.delete(kode);
    if (!data || data.berlaku < Date.now()) return res.redirect(302, '/');
    try {
        const habis = await masaAktif(data.schema);
        if (!habis) return res.redirect(302, '/');
        await masukKeSchema(req, res, data.schema, data.email, data.password, habis);
    } catch (err) {
        console.error('[trial] masuk:', err);
    }
    return res.redirect(302, '/');
}

/** Login di halaman login POS (dipanggil oleh authClient.signIn.email). */
async function loginPos(req, res) {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const salah = () => res.status(401).json({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Email atau password salah' });
    try {
        const f = email && password ? await cariSchema(email) : null;
        if (!f) return salah();
        const aktif = f.status === 'active' && f.expires_at.getTime() > Date.now();
        if (!aktif) {
            // Password tetap dicek dulu supaya status akun tidak bocor ke orang lain
            const akun = await tenantFor(f.schema_name).db.oneOrNone(`
                SELECT a.password FROM "user" u JOIN account a ON a."userId" = u.id AND a."providerId" = 'credential'
                 WHERE lower(u.email) = $1`, [email]);
            if (!akun?.password || !(await verifyPassword({ hash: akun.password, password }))) return salah();
            return res.status(401).json({ code: 'TRIAL_EXPIRED', message: habisMsg });
        }
        const r = await masukKeSchema(req, res, f.schema_name, email, password, f.expires_at);
        res.status(r.status).type('application/json').send(await r.text());
    } catch (err) {
        console.error('[trial] login POS:', err);
        return res.status(503).json({ code: 'UNAVAILABLE', message: 'Belum bisa masuk. Silakan coba lagi.' });
    }
}

async function admin(req, res) {
    const key = String(req.query.key ?? req.headers['x-admin-key'] ?? '');
    if (!ADMIN_KEY || key !== ADMIN_KEY) return res.status(404).json({ error: 'Not found' });
    res.json(await baseDb.any(`
        SELECT nama, nama_usaha, no_hp, email, status, claimed_at AS daftar, expires_at AS habis
          FROM trial_registry WHERE email IS NOT NULL ORDER BY claimed_at DESC`));
}

export function setupTrial(app) {
    // Di belakang proxy Coolify: IP asli pengunjung (pembatasan) & deteksi https (cookie Secure)
    app.set('trust proxy', true);
    const json = express.json();
    // daftarUrl: halaman pendaftaran di landing page (TRIAL_SIGNUP_URL), ditautkan dari halaman login
    app.get('/trial/status', (_req, res) => res.json({ trial: true, minutes: TRIAL_MINUTES, keepDays: KEEP_DAYS, daftarUrl: process.env.TRIAL_SIGNUP_URL || null }));
    app.get('/trial/admin', admin);
    app.post('/trial/start', json, mulai);
    app.post('/trial/login', json, loginLanding);
    app.get('/trial/masuk', serahTerima);
    app.post('/api/auth/sign-in/email', json, loginPos);
    app.use(middlewareTenant);
    // Better Auth milik schema pendaftar; tanpa schema: belum ada sesi
    app.all('/api/auth/*splat', (req, res) => {
        const t = currentTenant();
        if (t) return t.handler(req, res);
        if (req.path.endsWith('/get-session')) return res.json(null);
        return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' });
    });

    void (async () => {
        try {
            await siapkanRegistry();
            await bersihkan();
            await isiPool();
        } catch (err) {
            console.error('[trial] gagal memulai mode trial:', err);
        }
    })();
    setInterval(() => void bersihkan(), 60_000).unref();
    console.log(`[trial] Mode coba gratis aktif: ${TRIAL_MINUTES} menit per pendaftar, data disimpan ${KEEP_DAYS} hari, pool ${POOL_SIZE}`);
}
