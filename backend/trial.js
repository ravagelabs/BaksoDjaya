/**
 * Mode "Coba gratis" (aktif hanya bila TRIAL_MODE=1, dipakai di deployment demo, BUKAN di POS live).
 *
 * - Tiap pendaftar mendapat schema Postgres sendiri (trial_xxxxxxxxxx) berisi semua tabel POS yang
 *   masih kosong + akun owner. Banyak pendaftar bisa mencoba bersamaan tanpa saling melihat data.
 * - Schema pendaftar dikenali dari cookie `rw_coba` (ditandatangani dengan BETTER_AUTH_SECRET).
 *   Selama request berjalan, `db` (pg-promise) dan Better Auth diarahkan ke schema itu.
 * - Login: halaman login biasa (email + password). Dari landing page: POST /trial/start atau
 *   /trial/login -> kode sekali pakai -> GET /trial/masuk?kode=... -> langsung masuk.
 * - Daftar lewat Google: GET /trial/google -> Google -> /trial/google/callback -> toko kosong baru,
 *   langsung masuk. Aktif hanya bila GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET diisi.
 * - Setelah TRIAL_MINUTES (default 7 hari) akses dikunci; data disimpan TRIAL_KEEP_DAYS hari
 *   (default 7), lalu schema dihapus otomatis.
 * - Daftar pendaftar: GET /trial/admin?key=<TRIAL_ADMIN_KEY>
 */
import express from 'express';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { baseDb, pgp, dbUrl } from './db/db.js';
import { bacaToken } from './routes/pesan.js';
import { buatAuth } from './auth.js';
import { currentTenant, tenantStore } from './lib/tenant.js';
import { siapkanPembayaran, pasangRutePembayaran } from './pembayaran.js';

const num = (v, d) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const TRIAL_MINUTES = num(process.env.TRIAL_MINUTES, 7 * 24 * 60);
const KEEP_DAYS = num(process.env.TRIAL_KEEP_DAYS, 7);
const POOL_SIZE = num(process.env.TRIAL_POOL_SIZE, 2);
const MAX_ACTIVE = num(process.env.TRIAL_MAX_ACTIVE, 200);
const MAX_PER_IP = num(process.env.TRIAL_MAX_PER_IP, 5);
const ADMIN_KEY = process.env.TRIAL_ADMIN_KEY || '';
// Pemilik Ravage POS: email (dipisah koma) yang boleh membuka halaman /admin setelah masuk seperti biasa
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const HARI_LANGGANAN = 30;
const SECRET = process.env.BETTER_AUTH_SECRET || 'dev-secret';
const COOKIE = 'rw_coba';
// Daftar/masuk lewat Google (tanpa dua env ini tombolnya tidak tampil dan rutenya menolak)
const G_ID = process.env.GOOGLE_CLIENT_ID || '';
const G_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const googleAktif = Boolean(G_ID && G_SECRET);
const G_CALLBACK = `${(process.env.PROD_URL || '').replace(/\/$/, '')}/trial/google/callback`;
const G_STATE = 'rw_gstate';
const TEMPLATE_SIAP = ['resto'];
// Situs depan: tujuan kembali kalau login dari formulir situs gagal
const SITUS_URL = (process.env.SITUS_URL || 'https://ravageworks.com').replace(/\/$/, '');

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SQL_SKEMA = ['db/init/01-better-auth.sql', 'db/init/02-schema.sql', 'db/migrations/001_redesign.sql', 'db/migrations/002_member.sql']
    .map((f) => new pgp.QueryFile(path.join(ROOT, f), { minify: false }));

// Pilihan umum F&B (bukan khusus bakso) untuk toko coba. Diisi hanya kalau tabel modifier masih kosong,
// jadi pilihan yang sudah diubah pemilik toko tidak tertimpa.
const PILIHAN_BAWAAN = `
    INSERT INTO modifier (group_name, kind, name, price, categories, sort)
    SELECT * FROM (VALUES
        ('Tingkat pedas', 'choice', 'Tidak pedas', 0, ARRAY['Makanan'], 1),
        ('Tingkat pedas', 'choice', 'Sedang', 0, ARRAY['Makanan'], 2),
        ('Tingkat pedas', 'choice', 'Pedas', 0, ARRAY['Makanan'], 3),
        ('Tambahan', 'extra', 'Telur', 5000, ARRAY['Makanan'], 4),
        ('Tambahan', 'extra', 'Kerupuk', 3000, ARRAY['Makanan'], 5),
        ('Es', 'choice', 'Normal', 0, ARRAY['Minuman'], 1),
        ('Es', 'choice', 'Sedikit es', 0, ARRAY['Minuman'], 2),
        ('Es', 'choice', 'Tanpa es', 0, ARRAY['Minuman'], 3),
        ('Gula', 'choice', 'Normal', 0, ARRAY['Minuman'], 4),
        ('Gula', 'choice', 'Kurang manis', 0, ARRAY['Minuman'], 5),
        ('Gula', 'choice', 'Tanpa gula', 0, ARRAY['Minuman'], 6),
        ('Saus', 'choice', 'Sambal', 0, ARRAY['Camilan'], 1),
        ('Saus', 'choice', 'Saus tomat', 0, ARRAY['Camilan'], 2),
        ('Saus', 'choice', 'Tanpa saus', 0, ARRAY['Camilan'], 3)
    ) AS v(group_name, kind, name, price, categories, sort)
    WHERE NOT EXISTS (SELECT 1 FROM modifier)`;

/** Hanya nama dengan pola ini yang boleh dibuat/dihapus: schema live tidak akan pernah cocok. */
const SCHEMA_RE = /^trial_[0-9a-f]{10}$/;
const assertSchema = (s) => { if (!SCHEMA_RE.test(s)) throw new Error(`Nama schema trial tidak valid: ${s}`); };

// ---------- koneksi per schema ----------
const tenants = new Map(); // schema -> { schema, db, auth, handler, pool, lastUsed }
// Toko yang dibuat sebelum migrasi member: tambahkan kolomnya sekali per proses (idempotent, hanya menambah)
const sudahNaik = new Set();
async function naikkanSkema(schema) {
    if (sudahNaik.has(schema)) return;
    await tenantFor(schema).db.none(SQL_SKEMA[SQL_SKEMA.length - 1]);
    sudahNaik.add(schema);
}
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
    await baseDb.none(`ALTER TABLE trial_registry ADD COLUMN IF NOT EXISTS via_google boolean NOT NULL DEFAULT false`);
    // 'coba' = masa coba gratis, 'langganan' = sudah bayar (expires_at = akhir masa langganan)
    await baseDb.none(`ALTER TABLE trial_registry ADD COLUMN IF NOT EXISTS paket text NOT NULL DEFAULT 'coba'`);
    // Produk lain yang diminati pendaftar saat pertama masuk (dipisah koma), untuk ditindaklanjuti pemilik
    await baseDb.none(`ALTER TABLE trial_registry ADD COLUMN IF NOT EXISTS minat text`);
    // Layar sambutan: NULL = pemilik belum melewatinya. Disimpan di server karena penanda di URL
    // (?baru=1) hilang kalau halaman dimuat ulang atau login Google kembali lewat tab lain.
    await baseDb.none(`ALTER TABLE trial_registry ADD COLUMN IF NOT EXISTS sambutan_at timestamptz`);
    // Isi paket langganan: 'member' (POS + Membership) atau 'pos'. Masa coba memakai semua fitur.
    await baseDb.none(`ALTER TABLE trial_registry ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'member'`);
    await baseDb.none(`UPDATE trial_registry SET sambutan_at = COALESCE(claimed_at, created_at)
                        WHERE sambutan_at IS NULL AND email IS NOT NULL AND COALESCE(claimed_at, created_at) < '2026-12-10T15:00:00Z'`);
    // Versi tur fitur terakhir yang sudah dilihat tiap pengguna (pemilik maupun karyawan)
    await baseDb.none(`
        CREATE TABLE IF NOT EXISTS tur_dilihat (
            schema_name TEXT NOT NULL,
            user_id     TEXT NOT NULL,
            versi       INT NOT NULL,
            PRIMARY KEY (schema_name, user_id)
        )`);
    await baseDb.none(`CREATE UNIQUE INDEX IF NOT EXISTS trial_registry_email_key ON trial_registry (lower(email)) WHERE email IS NOT NULL`);
    await siapkanPembayaran();
}

const cacheAktif = new Map(); // schema -> Date habis
/** Toko coba yang dibuat sebelum ada pilihan bawaan ikut mendapatkannya (sekali, hanya bila masih kosong). */
async function isiPilihanTokoLama() {
    const rows = await baseDb.any(`SELECT schema_name FROM trial_registry WHERE status IN ('active', 'ready')`);
    for (const { schema_name: s } of rows) {
        if (!SCHEMA_RE.test(s)) continue;
        await tenantFor(s).db.none(PILIHAN_BAWAAN).catch((err) => console.error(`[trial] pilihan bawaan ${s}:`, err.message));
    }
}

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
        await tx.none(PILIHAN_BAWAAN);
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
               email = $3, nama = $4, nama_usaha = $5, no_hp = $6, via_google = $7, sambutan_at = NULL
         WHERE schema_name = (SELECT schema_name FROM trial_registry WHERE status = 'ready'
                               ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING schema_name, expires_at`, [TRIAL_MINUTES, ip, d.email, d.nama, d.namaUsaha, d.noHp || null, Boolean(d.viaGoogle)]);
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
        // Toko milik pemilik Ravage POS (ADMIN_EMAILS) tidak pernah habis: panel /admin dibuka dari toko itu.
        if (ADMIN_EMAILS.length) {
            const dibuka = await baseDb.any(`
                UPDATE trial_registry SET status = 'active', paket = 'langganan', expires_at = now() + interval '10 years'
                 WHERE lower(email) = ANY($1) AND status IN ('active', 'expired') AND (status = 'expired' OR expires_at < now() + interval '1 year')
             RETURNING schema_name`, [ADMIN_EMAILS]);
            for (const { schema_name } of dibuka) {
                cacheAktif.delete(schema_name);
                console.log(`[trial] ${schema_name} milik admin dibuka permanen`);
            }
        }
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
            await baseDb.none('DELETE FROM tur_dilihat WHERE schema_name = $1', [schema_name]).catch(() => {});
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
const RUTE_DATA = /^\/(bantuan|products|bills|customers|shifts|modifiers|tables|expenses|reports|events|uploads|pesan\/kode)(\/|$)/;

async function middlewareTenant(req, res, next) {
    try {
        // Pelanggan yang scan QR meja: toko dibaca dari token QR, bukan dari cookie
        if (req.path === '/pesan/menu' || req.path === '/pesan/order') {
            const isi = bacaToken(req.query.t);
            if (!isi || !SCHEMA_RE.test(isi.toko)) return res.status(404).json({ error: 'QR tidak dikenali. Minta bantuan kasir.' });
            const exp = await masaAktif(isi.toko);
            if (!exp || exp.getTime() <= Date.now()) return res.status(410).json({ error: 'Toko ini sedang tidak menerima pesanan online.' });
            const row = await baseDb.oneOrNone('SELECT nama_usaha FROM trial_registry WHERE schema_name = $1', [isi.toko]);
            req.namaToko = row?.nama_usaha || null;
            await naikkanSkema(isi.toko);
            return tenantStore.run(tenantFor(isi.toko), next);
        }
        const schema = bacaCookie(req);
        const butuh = RUTE_DATA.test(req.path);
        if (schema) {
            const exp = await masaAktif(schema);
            if (exp && exp.getTime() > Date.now()) {
                await naikkanSkema(schema);
                return tenantStore.run(tenantFor(schema), next);
            }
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

const SUDAH_ADA = 'Email ini sudah terdaftar. Silakan masuk dengan email dan password Anda.';

/** Ambil satu toko kosong untuk pendaftar ini dan jadikan ia owner-nya. Mengembalikan { k } atau { galat }. */
async function daftarkan(ip, d) {
    if (await baseDb.oneOrNone(`SELECT 1 FROM trial_registry WHERE lower(email) = $1`, [d.email])) {
        return { galat: { status: 409, kode: 'terdaftar', error: SUDAH_ADA } };
    }
    const { aktif, perIp } = await baseDb.one(`
        SELECT count(*) FILTER (WHERE status = 'active' AND expires_at > now())::int AS aktif,
               count(*) FILTER (WHERE ip = $1 AND claimed_at > now() - interval '1 hour')::int AS "perIp"
          FROM trial_registry`, [ip]);
    if (perIp >= MAX_PER_IP) return { galat: { status: 429, kode: 'sering', error: 'Terlalu banyak pendaftaran dari perangkat ini. Coba lagi nanti.' } };
    if (aktif >= MAX_ACTIVE) return { galat: { status: 503, kode: 'penuh', error: 'Kuota demo sedang penuh. Silakan hubungi kami.' } };

    let k = await klaim(ip, d);
    if (!k) { await berurutan(siapkanSatu); k = await klaim(ip, d); }
    void isiPool();
    if (!k) return { galat: { status: 503, kode: 'belum-siap', error: 'Demo belum siap. Silakan coba lagi sebentar.' } };

    const t = tenantFor(k.schema_name);
    await t.db.tx(async (tx) => {
        const owner = await tx.one(`SELECT id FROM "user" WHERE role = 'owner' ORDER BY "createdAt" LIMIT 1`);
        await tx.none(`UPDATE "user" SET email = $1, name = $2, "updatedAt" = now() WHERE id = $3`, [d.email, d.nama, owner.id]);
        await tx.none(`UPDATE account SET password = $1, "updatedAt" = now() WHERE "userId" = $2 AND "providerId" = 'credential'`, [await hashPassword(d.password), owner.id]);
    });
    cacheAktif.set(k.schema_name, k.expires_at);
    console.log(`[trial] ${k.schema_name} didaftarkan oleh ${d.email} (${d.namaUsaha})${d.viaGoogle ? ' lewat Google' : ''}, habis ${k.expires_at.toISOString()}`);
    return { k };
}

async function mulai(req, res) {
    const [d, galat] = daftarCek(req.body ?? {});
    if (galat) return res.status(400).json({ error: galat });
    try {
        const h = await daftarkan(req.ip || 'unknown', d);
        if (h.galat) return res.status(h.galat.status).json({ error: h.galat.error });
        const k = h.k;
        return res.json({ ok: true, expiresAt: k.expires_at.toISOString(), kode: buatKode({ schema: k.schema_name, email: d.email, password: d.password }) });
    } catch (err) {
        if (String(err).includes('trial_registry_email_key')) {
            return res.status(409).json({ error: SUDAH_ADA });
        }
        console.error('[trial] start:', err);
        return res.status(500).json({ error: 'Demo belum berhasil disiapkan. Silakan coba lagi.' });
    }
}

// ---------- daftar / masuk lewat Google ----------
const kembali = (res, galat) => res.redirect(302, `/kasir?galat=${galat}`);

/** GET /trial/google[?usaha=Nama Usaha] : lempar ke layar pilih akun Google. */
function mulaiGoogle(req, res) {
    if (!googleAktif) return kembali(res, 'google');
    const state = randomBytes(16).toString('hex');
    const usaha = String(req.query.usaha ?? '').trim().slice(0, 100);
    // tpl: template yang dipilih di ravageworks.com sebelum daftar (hanya yang sudah siap dipakai)
    const tpl = TEMPLATE_SIAP.includes(String(req.query.tpl ?? '')) ? String(req.query.tpl) : '';
    res.cookie(G_STATE, `${state}.${Buffer.from(usaha).toString('base64url')}.${tpl}`, {
        httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/trial/google', maxAge: 10 * 60_000,
    });
    const q = new URLSearchParams({
        client_id: G_ID, redirect_uri: G_CALLBACK, response_type: 'code',
        scope: 'openid email profile', state, prompt: 'select_account',
    });
    return res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${q}`);
}

// VPS tanpa IPv6 yang jalan: Node mencoba IPv6+IPv4 bergantian dengan batas 250 ms lalu
// ETIMEDOUT. Utamakan IPv4 dan beri waktu sambung yang wajar, plus satu kali coba ulang.
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

async function fetchGoogle(url, opsi) {
    for (let i = 0; ; i++) {
        try {
            return await fetch(url, { ...opsi, signal: AbortSignal.timeout(15_000) });
        } catch (err) {
            if (i >= 1) throw err;
            console.warn('[trial] google: coba ulang setelah', err?.cause?.code || err?.name);
        }
    }
}

/** Tukar kode dari Google dengan identitas. Token diambil langsung dari Google lewat HTTPS. */
async function identitasGoogle(code) {
    const r = await fetchGoogle('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, client_id: G_ID, client_secret: G_SECRET, redirect_uri: G_CALLBACK, grant_type: 'authorization_code' }),
    });
    if (!r.ok) {
        console.error('[trial] google: tukar kode ditolak', r.status, (await r.text()).slice(0, 200));
        return null;
    }
    const { id_token: idToken } = await r.json();
    const bagian = String(idToken ?? '').split('.');
    if (bagian.length !== 3) return null;
    const p = JSON.parse(Buffer.from(bagian[1], 'base64url').toString('utf8'));
    const issOk = p.iss === 'https://accounts.google.com' || p.iss === 'accounts.google.com';
    if (!issOk || p.aud !== G_ID || !(p.exp * 1000 > Date.now())) return null;
    if (!p.email || (p.email_verified !== true && p.email_verified !== 'true')) return null;
    return { email: String(p.email).toLowerCase(), nama: String(p.name || p.given_name || p.email.split('@')[0]).slice(0, 80) };
}

/** GET /trial/google/callback : akun baru -> toko kosong baru; akun lama -> masuk ke tokonya. */
async function selesaiGoogle(req, res) {
    const m = new RegExp(`(?:^|;\\s*)${G_STATE}=([^;]+)`).exec(req.headers.cookie || '');
    res.clearCookie(G_STATE, { path: '/trial/google' });
    const [state, usahaB64 = '', tpl = ''] = m ? decodeURIComponent(m[1]).split('.') : [];
    const a = Buffer.from(String(req.query.state ?? '')), b = Buffer.from(state ?? '');
    if (!googleAktif || !state || a.length !== b.length || !timingSafeEqual(a, b) || !req.query.code) return kembali(res, 'google');
    try {
        const g = await identitasGoogle(String(req.query.code));
        if (!g) return kembali(res, 'google');
        const password = randomBytes(24).toString('hex'); // tidak pernah diperlihatkan; diganti tiap masuk lewat Google

        let reg = await baseDb.oneOrNone(`SELECT schema_name, status, expires_at, via_google FROM trial_registry WHERE lower(email) = $1`, [g.email]);
        let baru = false;
        if (!reg) {
            // Email karyawan di toko orang lain tidak boleh membuat toko baru (login-nya jadi rancu)
            if (await cariSchema(g.email)) return kembali(res, 'pakai-password');
            const usaha = Buffer.from(usahaB64, 'base64url').toString('utf8').trim();
            const d = { email: g.email, nama: g.nama, namaUsaha: usaha.length >= 2 ? usaha : `Usaha ${g.nama.split(' ')[0]}`, noHp: null, password, viaGoogle: true };
            const h = await daftarkan(req.ip || 'unknown', d);
            if (h.galat) return kembali(res, h.galat.kode);
            reg = h.k; baru = true;
            // Template dan nama usaha sudah dipilih di situs: layar sambutan tidak perlu bertanya lagi
            if (TEMPLATE_SIAP.includes(tpl) && usaha.length >= 2) {
                await baseDb.none(`UPDATE trial_registry SET sambutan_at = now() WHERE schema_name = $1`, [reg.schema_name]);
            }
        } else {
            if (!reg.via_google) return kembali(res, 'pakai-password');
            if (reg.status !== 'active' || !reg.expires_at || reg.expires_at.getTime() <= Date.now()) return kembali(res, 'habis');
            await tenantFor(reg.schema_name).db.none(`
                UPDATE account SET password = $1, "updatedAt" = now()
                 WHERE "providerId" = 'credential' AND "userId" = (SELECT id FROM "user" WHERE lower(email) = $2)`, [await hashPassword(password), g.email]);
        }
        const r = await masukKeSchema(req, res, reg.schema_name, g.email, password, reg.expires_at);
        if (!r.ok) return kembali(res, 'google');
        return res.redirect(302, baru ? '/kasir?baru=1' : '/kasir');
    } catch (err) {
        console.error('[trial] google:', err);
        return kembali(res, 'google');
    }
}

/** GET /trial/saya : info masa coba toko yang sedang dibuka (untuk banner di aplikasi). */
async function saya(req, res) {
    try {
        const schema = bacaCookie(req);
        const row = schema ? await baseDb.oneOrNone(`SELECT nama_usaha, expires_at, paket, tier, email, sambutan_at FROM trial_registry WHERE schema_name = $1 AND status = 'active'`, [schema]) : null;
        if (!row?.expires_at) return res.json({ trial: false });
        const sisaHari = Math.max(0, Math.ceil((row.expires_at.getTime() - Date.now()) / 86400_000));
        // Sambutan hanya untuk pemilik toko, bukan karyawannya
        let perluSambutan = false;
        if (!row.sambutan_at && row.email) {
            const sesi = await tenantFor(schema).auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null);
            perluSambutan = String(sesi?.user?.email || '').toLowerCase() === String(row.email).toLowerCase();
        }
        // Status pembayaran terakhir (untuk chip "Menunggu konfirmasi"); tabel belum ada -> abaikan
        const bayar = await baseDb.oneOrNone(`SELECT status FROM trial_pembayaran WHERE schema_name = $1 ORDER BY dibuat_at DESC LIMIT 1`, [schema]).catch(() => null);
        return res.json({
            trial: true, pembayaran: bayar?.status ?? null, namaUsaha: row.nama_usaha, expiresAt: row.expires_at.toISOString(), sisaHari, totalHari: Math.round(TRIAL_MINUTES / 1440),
            paket: row.paket, member: row.tier === 'member', admin: ADMIN_EMAILS.includes(String(row.email || '').toLowerCase()), perluSambutan,
        });
    } catch (err) {
        console.error('[trial] saya:', err);
        return res.json({ trial: false });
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

/** POST /trial/pintu (formulir biasa dari ravageworks.com): masuk dengan ID + password, lalu ke Kasir.
 *  Gagal -> kembali ke situs dengan ?galat=<kode> supaya pesannya tampil di dialog Masuk. */
const cobaPintu = new Map();
async function pintu(req, res) {
    const balik = (kode) => res.redirect(303, `${SITUS_URL}/?galat=${kode}`);
    const ip = req.ip || 'unknown', kini = Date.now();
    const c = cobaPintu.get(ip);
    if (c && kini - c.mulai < 60_000) { if (++c.n > 10) return balik('sering'); } else cobaPintu.set(ip, { mulai: kini, n: 1 });
    if (cobaPintu.size > 5000) cobaPintu.clear();
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    try {
        const f = email && password ? await cariSchema(email) : null;
        if (!f) return balik('sandi');
        const akun = await tenantFor(f.schema_name).db.oneOrNone(`
            SELECT a.password FROM "user" u JOIN account a ON a."userId" = u.id AND a."providerId" = 'credential'
             WHERE lower(u.email) = $1`, [email]);
        if (!akun?.password || !(await verifyPassword({ hash: akun.password, password }))) return balik('sandi');
        if (f.status !== 'active' || f.expires_at.getTime() <= kini) return balik('habis');
        const r = await masukKeSchema(req, res, f.schema_name, email, password, f.expires_at);
        return r.ok ? res.redirect(303, '/kasir') : balik('sandi');
    } catch (err) {
        console.error('[trial] pintu:', err);
        return balik('google');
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

const MINAT = ['bengkel', 'retail-hobi', 'workspace'];
/** POST /trial/usaha { namaUsaha, minat?: string[] } : diisi pemilik toko di layar sambutan pertama. */
async function simpanUsaha(req, res) {
    try {
        const schema = bacaCookie(req);
        const sesi = schema ? await tenantFor(schema).auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null) : null;
        const email = String(sesi?.user?.email || '').toLowerCase();
        if (!email) return res.status(401).json({ error: 'Silakan masuk dulu.' });
        const nama = String(req.body?.namaUsaha ?? '').trim();
        if (nama.length < 2 || nama.length > 100) return res.status(400).json({ error: 'Isi nama usaha Anda.' });
        const minat = (Array.isArray(req.body?.minat) ? req.body.minat : []).filter((m) => MINAT.includes(m)).join(',') || null;
        // Hanya pendaftar (bukan karyawan) yang boleh mengganti nama usahanya
        const row = await baseDb.oneOrNone(
            `UPDATE trial_registry SET nama_usaha = $2, minat = $3, sambutan_at = now() WHERE schema_name = $1 AND lower(email) = $4 RETURNING nama_usaha`,
            [schema, nama, minat, email]);
        if (!row) return res.status(403).json({ error: 'Hanya pemilik toko yang bisa mengubah nama usaha.' });
        res.json({ namaUsaha: row.nama_usaha });
    } catch (err) {
        console.error('[trial] simpan usaha:', err);
        res.status(500).json({ error: 'Belum tersimpan. Silakan coba lagi.' });
    }
}

/** Pengguna yang sedang masuk di toko ini (dari sesi Better Auth), atau null. */
async function penggunaSesi(req) {
    const schema = bacaCookie(req);
    if (!schema) return null;
    const sesi = await tenantFor(schema).auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null);
    return sesi?.user?.id ? { schema, id: String(sesi.user.id) } : null;
}

/** GET /trial/tur : versi tur fitur terakhir yang sudah dilihat pengguna ini (0 = belum pernah). */
async function bacaTur(req, res) {
    try {
        const u = await penggunaSesi(req);
        if (!u) return res.status(401).json({ error: 'Silakan masuk dulu.' });
        const row = await baseDb.oneOrNone('SELECT versi FROM tur_dilihat WHERE schema_name = $1 AND user_id = $2', [u.schema, u.id]);
        res.json({ versi: row?.versi ?? 0 });
    } catch (err) {
        console.error('[trial] baca tur:', err);
        res.status(500).json({ error: 'Belum bisa dimuat.' });
    }
}

/** POST /trial/tur { versi } : tandai tur sudah dilihat sampai versi ini. */
async function simpanTur(req, res) {
    try {
        const u = await penggunaSesi(req);
        if (!u) return res.status(401).json({ error: 'Silakan masuk dulu.' });
        const versi = Math.max(0, Math.min(1000, Math.round(Number(req.body?.versi) || 0)));
        await baseDb.none(`
            INSERT INTO tur_dilihat (schema_name, user_id, versi) VALUES ($1, $2, $3)
            ON CONFLICT (schema_name, user_id) DO UPDATE SET versi = EXCLUDED.versi`, [u.schema, u.id, versi]);
        res.json({ versi });
    } catch (err) {
        console.error('[trial] simpan tur:', err);
        res.status(500).json({ error: 'Belum tersimpan.' });
    }
}

/** Pemilik Ravage POS = sedang masuk (sesi Better Auth sah) dengan email yang ada di ADMIN_EMAILS. */
async function pemilik(req) {
    const schema = bacaCookie(req);
    if (!schema || !ADMIN_EMAILS.length) return false;
    const sesi = await tenantFor(schema).auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null);
    return ADMIN_EMAILS.includes(String(sesi?.user?.email || '').toLowerCase());
}

/** GET /trial/admin/daftar : semua pendaftar, terbaru di atas. */
async function adminDaftar(req, res) {
    try {
        if (!(await pemilik(req))) return res.status(404).json({ error: 'Not found' });
        res.json(await baseDb.any(`
            SELECT schema_name AS id, nama, nama_usaha, no_hp, email, status, paket, minat, via_google, claimed_at AS daftar, expires_at AS habis
              FROM trial_registry WHERE email IS NOT NULL ORDER BY claimed_at DESC`));
    } catch (err) {
        console.error('[trial] admin daftar:', err);
        res.status(500).json({ error: 'Daftar belum bisa dimuat.' });
    }
}

/** POST /trial/admin/ubah { id, aksi: 'perpanjang' | 'langganan' | 'coba', hari? } */
async function adminUbah(req, res) {
    try {
        if (!(await pemilik(req))) return res.status(404).json({ error: 'Not found' });
        const id = String(req.body?.id ?? '');
        const aksi = String(req.body?.aksi ?? '');
        if (!SCHEMA_RE.test(id) || !['perpanjang', 'langganan', 'coba'].includes(aksi)) return res.status(400).json({ error: 'Permintaan tidak dikenali.' });
        const hari = Math.min(366, Math.max(1, Math.round(Number(req.body?.hari) || (aksi === 'langganan' ? HARI_LANGGANAN : 7))));
        // Masa aktif dihitung dari yang lebih akhir: sekarang atau sisa masa yang masih ada
        const row = await baseDb.oneOrNone(`
            UPDATE trial_registry
               SET status = 'active',
                   paket = CASE WHEN $2 = 'perpanjang' THEN paket ELSE $2 END,
                   expires_at = CASE WHEN $2 = 'coba' THEN expires_at ELSE GREATEST(expires_at, now()) + make_interval(days => $3::int) END
             WHERE schema_name = $1 AND email IS NOT NULL AND status IN ('active', 'expired') AND expires_at IS NOT NULL
         RETURNING schema_name AS id, status, paket, expires_at AS habis`, [id, aksi, hari]);
        if (!row) return res.status(404).json({ error: 'Toko tidak ditemukan (mungkin datanya sudah dihapus).' });
        cacheAktif.delete(id);
        console.log(`[trial] admin: ${id} ${aksi} ${hari} hari`);
        res.json(row);
    } catch (err) {
        console.error('[trial] admin ubah:', err);
        res.status(500).json({ error: 'Perubahan belum tersimpan.' });
    }
}

export function setupTrial(app) {
    // Di belakang proxy Coolify: IP asli pengunjung (pembatasan) & deteksi https (cookie Secure)
    app.set('trust proxy', true);
    const json = express.json();
    app.get('/trial/status', (_req, res) => res.json({ trial: true, minutes: TRIAL_MINUTES, keepDays: KEEP_DAYS, google: googleAktif }));
    app.get('/trial/google', mulaiGoogle);
    app.get('/trial/google/callback', selesaiGoogle);
    app.get('/trial/saya', saya);
    app.get('/trial/admin', admin);
    app.post('/trial/usaha', json, simpanUsaha);
    app.get('/trial/tur', bacaTur);
    app.post('/trial/tur', json, simpanTur);
    app.get('/trial/admin/daftar', adminDaftar);
    app.post('/trial/admin/ubah', json, adminUbah);
    pasangRutePembayaran(app, { bacaCookie, tenantFor, fromNodeHeaders, pemilik, hapusCache: (id) => cacheAktif.delete(id) });
    app.post('/trial/start', json, mulai);
    app.post('/trial/login', json, loginLanding);
    app.post('/trial/pintu', express.urlencoded({ extended: false, limit: '2kb' }), pintu);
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
            await isiPilihanTokoLama();
            await bersihkan();
            await isiPool();
        } catch (err) {
            console.error('[trial] gagal memulai mode trial:', err);
        }
    })();
    setInterval(() => void bersihkan(), 60_000).unref();
    console.log(`[trial] Mode coba gratis aktif: ${TRIAL_MINUTES} menit per pendaftar, data disimpan ${KEEP_DAYS} hari, pool ${POOL_SIZE}, Google ${googleAktif ? 'aktif' : 'mati'}`);
}
