/**
 * Pembayaran langganan lewat transfer bank.
 * Aplikasi tidak memindahkan uang: ia menampilkan tujuan transfer, mencatat bukti, dan
 * pemilik Ravage POS menekan Terima / Tolak. Tujuan transfer dibaca dari env server
 * (BAYAR_BANK, BAYAR_ATAS_NAMA, BAYAR_NOREK); belum diisi -> klien memakai WhatsApp.
 */
import express from 'express';
import { baseDb } from './db/db.js';

// Harga di satu tempat: layar dan catatan pembayaran selalu memakai angka ini.
export const PAKET = {
    pos: { nama: 'Ravage POS', bulanan: 199_000, tahunan: 1_990_000, tersedia: true },
    member: { nama: 'Ravage POS + Membership', bulanan: 349_000, tahunan: 3_490_000, tersedia: false }, // aktif setelah tahap B2
};
const HARI = { bulanan: 30, tahunan: 365 };
const BUKTI_MAKS = 2 * 1024 * 1024;
const BUKTI_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

const tujuan = () => {
    const bank = process.env.BAYAR_BANK, atasNama = process.env.BAYAR_ATAS_NAMA, rekening = process.env.BAYAR_NOREK;
    return bank && atasNama && rekening ? { bank, atasNama, rekening } : null;
};

export async function siapkanPembayaran() {
    await baseDb.none(`
        CREATE TABLE IF NOT EXISTS trial_pembayaran (
            id          BIGSERIAL PRIMARY KEY,
            schema_name TEXT NOT NULL,
            paket       TEXT NOT NULL,
            periode     TEXT NOT NULL,
            jumlah      INT  NOT NULL,
            bukti       BYTEA,
            bukti_tipe  TEXT,
            status      TEXT NOT NULL DEFAULT 'menunggu',
            alasan      TEXT,
            dibuat_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
            diputus_at  TIMESTAMPTZ
        )`);
    await baseDb.none(`CREATE INDEX IF NOT EXISTS trial_pembayaran_toko ON trial_pembayaran (schema_name, dibuat_at DESC)`);
    // Satu permintaan menunggu per toko
    await baseDb.none(`CREATE UNIQUE INDEX IF NOT EXISTS trial_pembayaran_satu_menunggu ON trial_pembayaran (schema_name) WHERE status = 'menunggu'`);
}

/** deps: { bacaCookie, tenantFor, fromNodeHeaders, pemilik, hapusCache, SCHEMA_RE } */
export function pasangRutePembayaran(app, deps) {
    const { bacaCookie, tenantFor, fromNodeHeaders, pemilik, hapusCache } = deps;
    const json = express.json({ limit: '3mb' });

    /** Toko dari cookie + apakah yang masuk adalah pemilik toko (bukan karyawan). */
    async function pemilikToko(req) {
        const schema = bacaCookie(req);
        if (!schema) return null;
        const row = await baseDb.oneOrNone(`SELECT nama_usaha, email, paket FROM trial_registry WHERE schema_name = $1 AND status = 'active'`, [schema]);
        if (!row?.email) return null;
        const sesi = await tenantFor(schema).auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null);
        if (String(sesi?.user?.email || '').toLowerCase() !== String(row.email).toLowerCase()) return null;
        return { schema, ...row };
    }

    // Harga + tujuan transfer + status pembayaran terakhir toko ini
    app.get('/trial/bayar', async (req, res) => {
        try {
            const toko = await pemilikToko(req);
            if (!toko) return res.status(401).json({ error: 'Masuk sebagai pemilik toko untuk berlangganan.' });
            const terakhir = await baseDb.oneOrNone(
                `SELECT id, paket, periode, jumlah, status, alasan, dibuat_at FROM trial_pembayaran WHERE schema_name = $1 ORDER BY dibuat_at DESC LIMIT 1`, [toko.schema]);
            res.json({ paket: PAKET, namaToko: toko.nama_usaha, tujuan: tujuan(), terakhir });
        } catch (err) {
            console.error('[bayar] info:', err);
            res.status(500).json({ error: 'Informasi pembayaran belum bisa dimuat.' });
        }
    });

    // Kirim bukti transfer. Jumlah dihitung di server, kiriman klien diabaikan.
    app.post('/trial/bayar', json, async (req, res) => {
        try {
            const toko = await pemilikToko(req);
            if (!toko) return res.status(401).json({ error: 'Masuk sebagai pemilik toko untuk berlangganan.' });
            const paket = String(req.body?.paket ?? ''), periode = String(req.body?.periode ?? '');
            if (!PAKET[paket]?.tersedia || !HARI[periode]) return res.status(400).json({ error: 'Paket belum tersedia.' });
            const m = BUKTI_RE.exec(String(req.body?.bukti ?? ''));
            if (!m) return res.status(400).json({ error: 'Lampirkan foto bukti transfer (JPG, PNG, atau WebP).' });
            const data = Buffer.from(m[2], 'base64');
            if (!data.length || data.length > BUKTI_MAKS) return res.status(400).json({ error: 'Foto bukti terlalu besar. Maksimal 2 MB.' });
            try {
                const row = await baseDb.one(
                    `INSERT INTO trial_pembayaran (schema_name, paket, periode, jumlah, bukti, bukti_tipe) VALUES ($1,$2,$3,$4,$5,$6)
                     RETURNING id, paket, periode, jumlah, status, dibuat_at`,
                    [toko.schema, paket, periode, PAKET[paket][periode], data, m[1]]);
                console.log(`[bayar] ${toko.schema} mengirim bukti ${paket}/${periode}`);
                res.json(row);
            } catch (err) {
                if (err.code === '23505') return res.status(409).json({ error: 'Bukti sebelumnya masih kami periksa.' });
                throw err;
            }
        } catch (err) {
            console.error('[bayar] kirim:', err);
            res.status(500).json({ error: 'Bukti belum tersimpan. Silakan coba lagi.' });
        }
    });

    // ---- pemilik Ravage POS ----
    app.get('/trial/admin/pembayaran', async (req, res) => {
        try {
            if (!(await pemilik(req))) return res.status(404).json({ error: 'Not found' });
            res.json(await baseDb.any(`
                SELECT p.id, p.schema_name AS toko, r.nama_usaha, r.email, r.no_hp, p.paket, p.periode, p.jumlah, p.status, p.alasan, p.dibuat_at, p.diputus_at
                  FROM trial_pembayaran p LEFT JOIN trial_registry r ON r.schema_name = p.schema_name
                 ORDER BY (p.status = 'menunggu') DESC, p.dibuat_at DESC LIMIT 50`));
        } catch (err) {
            console.error('[bayar] admin daftar:', err);
            res.status(500).json({ error: 'Daftar belum bisa dimuat.' });
        }
    });

    app.get('/trial/admin/pembayaran/:id/bukti', async (req, res) => {
        try {
            if (!(await pemilik(req))) return res.status(404).json({ error: 'Not found' });
            const row = await baseDb.oneOrNone(`SELECT bukti, bukti_tipe FROM trial_pembayaran WHERE id = $1`, [Number(req.params.id) || 0]);
            if (!row?.bukti) return res.status(404).json({ error: 'Bukti tidak ada.' });
            res.set({ 'Content-Type': row.bukti_tipe, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(row.bukti);
        } catch (err) {
            console.error('[bayar] bukti:', err);
            res.status(500).json({ error: 'Bukti belum bisa dimuat.' });
        }
    });

    // Terima: tandai diterima dan perpanjang masa aktif dalam satu transaksi. Tolak: simpan alasan.
    app.post('/trial/admin/pembayaran/putus', json, async (req, res) => {
        try {
            if (!(await pemilik(req))) return res.status(404).json({ error: 'Not found' });
            const id = Number(req.body?.id) || 0, aksi = String(req.body?.aksi ?? '');
            const alasan = String(req.body?.alasan ?? '').trim().slice(0, 200);
            if (!id || !['terima', 'tolak'].includes(aksi)) return res.status(400).json({ error: 'Permintaan tidak dikenali.' });
            if (aksi === 'tolak' && !alasan) return res.status(400).json({ error: 'Tulis alasan singkat penolakan.' });
            const hasil = await baseDb.tx(async (t) => {
                const p = await t.oneOrNone(
                    `UPDATE trial_pembayaran SET status = $2, alasan = $3, diputus_at = now() WHERE id = $1 AND status = 'menunggu'
                     RETURNING id, schema_name, periode, status`, [id, aksi === 'terima' ? 'diterima' : 'ditolak', aksi === 'tolak' ? alasan : null]);
                if (!p) return null;
                if (aksi === 'terima') {
                    const r = await t.oneOrNone(
                        `UPDATE trial_registry SET status = 'active', paket = 'langganan',
                                expires_at = GREATEST(expires_at, now()) + make_interval(days => $2::int)
                          WHERE schema_name = $1 AND email IS NOT NULL AND status IN ('active', 'expired') AND expires_at IS NOT NULL
                      RETURNING expires_at`, [p.schema_name, HARI[p.periode]]);
                    if (!r) throw Object.assign(new Error('toko hilang'), { kode: 'TOKO' });
                    p.habis = r.expires_at;
                }
                return p;
            });
            if (!hasil) return res.status(409).json({ error: 'Pembayaran ini sudah diputuskan.' });
            if (aksi === 'terima') hapusCache(hasil.schema_name);
            console.log(`[bayar] admin: ${hasil.schema_name} ${aksi}`);
            res.json(hasil);
        } catch (err) {
            if (err.kode === 'TOKO') return res.status(404).json({ error: 'Toko tidak ditemukan (mungkin datanya sudah dihapus).' });
            console.error('[bayar] putus:', err);
            res.status(500).json({ error: 'Keputusan belum tersimpan.' });
        }
    });
}
