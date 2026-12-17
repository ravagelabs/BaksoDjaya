/**
 * Tide: asisten di dalam aplikasi. Menjawab, memberi saran, dan mengusulkan perubahan
 * (menu, meja, tampilan). Usulan TIDAK dijalankan di sini: pengguna menekan "Terapkan",
 * lalu /bantuan/terapkan memvalidasi ulang dan menjalankannya.
 * Otak: Claude lewat ANTHROPIC_API_KEY (server saja). Tanpa kunci -> jawaban bawaan.
 */
import express from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import db, { baseDb } from './db/db.js';
import { auth } from './auth.js';
import { currentTenant, trialMode } from './lib/tenant.js';
import { createProduct, updateProduct } from './controllers/productController.js';

const MODEL = process.env.BANTUAN_MODEL || 'claude-sonnet-5-5';
const BATAS_HARIAN = Number(process.env.BANTUAN_BATAS || 30);
const PANJANG_MAKS = 600;
const HEX = /^#[0-9a-f]{6}$/i;

const kuota = new Map(); // `${toko}:${user}:${tanggal}` -> jumlah

async function sesi(req) {
    const t = currentTenant();
    const a = t ? t.auth : trialMode ? null : auth;
    if (!a) return null;
    const s = await a.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null);
    return s?.user ? { user: s.user, toko: t?.schema || 'pos' } : null;
}

async function bacaSetelan() {
    const rows = await db.any(`SELECT key, value FROM app_setting WHERE key IN ('warna_utama', 'catatan_nota')`).catch(() => []);
    const o = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return { warna: HEX.test(o.warna_utama || '') ? o.warna_utama : null, catatanNota: o.catatan_nota || '' };
}
const simpanSetelan = (key, value) =>
    db.none(`INSERT INTO app_setting (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, value]);

async function namaUsaha() {
    const t = currentTenant();
    if (!t) return null;
    const r = await baseDb.oneOrNone(`SELECT nama_usaha FROM trial_registry WHERE schema_name = $1`, [t.schema]).catch(() => null);
    return r?.nama_usaha || null;
}

// ---------- alat yang boleh diusulkan Claude ----------
const ALAT = [
    { name: 'tambah_menu', description: 'Usulkan menu baru.', input_schema: { type: 'object', required: ['nama', 'harga'], properties: { nama: { type: 'string' }, harga: { type: 'integer', description: 'Rupiah, tanpa titik' }, kategori: { type: 'string' }, deskripsi: { type: 'string' } } } },
    { name: 'ubah_menu', description: 'Usulkan perubahan menu yang sudah ada (pakai id dari daftar menu).', input_schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, nama: { type: 'string' }, harga: { type: 'integer' }, kategori: { type: 'string' }, tersedia: { type: 'boolean', description: 'false = tandai habis' } } } },
    { name: 'tambah_meja', description: 'Usulkan meja baru.', input_schema: { type: 'object', required: ['kode'], properties: { kode: { type: 'string', description: 'Nama atau nomor meja, mis. 13 atau VIP 1' }, kursi: { type: 'integer' } } } },
    { name: 'ubah_meja', description: 'Usulkan ganti nama atau jumlah kursi meja (pakai id).', input_schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, kode: { type: 'string' }, kursi: { type: 'integer' } } } },
    { name: 'hapus_meja', description: 'Usulkan hapus meja (pakai id).', input_schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } },
    { name: 'ubah_tampilan', description: 'Usulkan perubahan tampilan toko: nama usaha, warna utama aplikasi (hex #rrggbb), atau catatan di bawah nota.', input_schema: { type: 'object', properties: { nama_usaha: { type: 'string' }, warna_utama: { type: 'string' }, catatan_nota: { type: 'string' } } } },
];

const rp = (n) => `Rp${Number(n).toLocaleString('id-ID')}`;

/** Periksa satu usulan terhadap data sekarang. Kembalikan { ringkasan } atau { galat }. */
async function periksa({ alat, masukan: m = {} }) {
    const menu = (id) => db.oneOrNone(`SELECT id, name, price FROM product WHERE id = $1`, [id]);
    const meja = (id) => db.oneOrNone(`SELECT id, code, seats FROM dining_table WHERE id = $1`, [id]);
    switch (alat) {
        case 'tambah_menu':
            if (!String(m.nama || '').trim() || !(Number.isInteger(m.harga) && m.harga > 0)) return { galat: 'Nama dan harga menu wajib diisi.' };
            return { ringkasan: `Tambah menu ${String(m.nama).trim()} · ${rp(m.harga)}${m.kategori ? ` · ${m.kategori}` : ''}` };
        case 'ubah_menu': {
            const p = await menu(m.id);
            if (!p) return { galat: 'Menu tidak ditemukan.' };
            if (m.harga !== undefined && !(Number.isInteger(m.harga) && m.harga > 0)) return { galat: 'Harga harus lebih dari 0.' };
            const ubah = [m.nama && `nama jadi ${m.nama}`, m.harga && `harga ${rp(p.price)} → ${rp(m.harga)}`, m.kategori && `kategori ${m.kategori}`,
                m.tersedia === false && 'tandai habis', m.tersedia === true && 'tandai tersedia'].filter(Boolean);
            return ubah.length ? { ringkasan: `${p.name}: ${ubah.join(', ')}` } : { galat: 'Tidak ada yang diubah.' };
        }
        case 'tambah_meja':
            if (!String(m.kode || '').trim()) return { galat: 'Nama meja wajib diisi.' };
            return { ringkasan: `Tambah meja ${String(m.kode).trim()} · ${m.kursi || 4} kursi` };
        case 'ubah_meja': {
            const t = await meja(m.id);
            if (!t) return { galat: 'Meja tidak ditemukan.' };
            const ubah = [m.kode && `nama jadi ${m.kode}`, m.kursi && `${m.kursi} kursi`].filter(Boolean);
            return ubah.length ? { ringkasan: `Meja ${t.code}: ${ubah.join(', ')}` } : { galat: 'Tidak ada yang diubah.' };
        }
        case 'hapus_meja': {
            const t = await meja(m.id);
            return t ? { ringkasan: `Hapus meja ${t.code}` } : { galat: 'Meja tidak ditemukan.' };
        }
        case 'ubah_tampilan': {
            if (m.warna_utama && !HEX.test(m.warna_utama)) return { galat: 'Kode warna tidak dikenali.' };
            const ubah = [m.nama_usaha && `nama usaha jadi ${m.nama_usaha}`, m.warna_utama && `warna utama ${m.warna_utama}`,
                m.catatan_nota !== undefined && `catatan nota: "${m.catatan_nota}"`].filter(Boolean);
            return ubah.length ? { ringkasan: `Tampilan: ${ubah.join(', ')}` } : { galat: 'Tidak ada yang diubah.' };
        }
        default:
            return { galat: 'Perintah tidak dikenali.' };
    }
}

async function jalankan({ alat, masukan: m = {} }, s) {
    switch (alat) {
        case 'tambah_menu':
            return createProduct({ name: m.nama, price: m.harga, category: m.kategori, description: m.deskripsi });
        case 'ubah_menu':
            return updateProduct(m.id, { name: m.nama, price: m.harga, category: m.kategori, is_available: m.tersedia });
        case 'tambah_meja':
            return db.one(`INSERT INTO dining_table (code, seats, sort) VALUES ($1, $2, COALESCE((SELECT max(sort) + 1 FROM dining_table), 1)) RETURNING id`,
                [String(m.kode).trim().slice(0, 20), Math.min(50, Math.max(1, Number(m.kursi) || 4))]);
        case 'ubah_meja':
            return db.one(`UPDATE dining_table SET code = COALESCE($2, code), seats = COALESCE($3, seats) WHERE id = $1 RETURNING id`,
                [m.id, m.kode ? String(m.kode).trim().slice(0, 20) : null, m.kursi ? Math.min(50, Math.max(1, Number(m.kursi))) : null]);
        case 'hapus_meja': {
            const aktif = await db.oneOrNone(`SELECT 1 FROM bill WHERE table_id = $1 AND status = 'pending' LIMIT 1`, [m.id]);
            if (aktif) throw new Error('Meja ini masih punya pesanan yang belum dibayar.');
            const dipakai = await db.oneOrNone(`SELECT 1 FROM bill WHERE table_id = $1 LIMIT 1`, [m.id]);
            if (dipakai) throw new Error('Meja ini punya riwayat pesanan, jadi tidak bisa dihapus. Ganti namanya saja.');
            return db.none(`DELETE FROM dining_table WHERE id = $1`, [m.id]);
        }
        case 'ubah_tampilan': {
            if (m.warna_utama) await simpanSetelan('warna_utama', m.warna_utama.toLowerCase());
            if (m.catatan_nota !== undefined) await simpanSetelan('catatan_nota', String(m.catatan_nota).trim().slice(0, 120));
            if (m.nama_usaha) {
                const t = currentTenant();
                const nama = String(m.nama_usaha).trim().slice(0, 100);
                const r = t && await baseDb.oneOrNone(`UPDATE trial_registry SET nama_usaha = $2 WHERE schema_name = $1 AND lower(email) = $3 RETURNING 1`,
                    [t.schema, nama, String(s.user.email).toLowerCase()]);
                if (!r) throw new Error('Nama usaha hanya bisa diganti oleh pemilik toko.');
            }
            return null;
        }
        default:
            throw new Error('Perintah tidak dikenali.');
    }
}

async function konteksToko() {
    const [menu, meja, setelan, nama] = await Promise.all([
        db.any(`SELECT id, name, price, category, is_available FROM product ORDER BY id LIMIT 200`),
        db.any(`SELECT id, code, seats FROM dining_table ORDER BY sort, code LIMIT 100`),
        bacaSetelan(),
        namaUsaha(),
    ]);
    return [
        `Nama usaha: ${nama || '(belum diisi)'}`,
        `Warna utama: ${setelan.warna || '#6536b5 (bawaan, ungu)'} · Catatan nota: ${setelan.catatanNota || '(kosong)'}`,
        `Menu (id | nama | harga | kategori | tersedia):`,
        ...menu.map((p) => `${p.id} | ${p.name} | ${p.price} | ${p.category || '-'} | ${p.is_available ? 'ya' : 'habis'}`),
        `Meja (id | nama | kursi):`,
        ...meja.map((t) => `${t.id} | ${t.code} | ${t.seats}`),
    ].join('\n');
}

const SISTEM = `Kamu Tide, asisten di aplikasi kasir Ravage POS (untuk resto, kafe, warung). Bahasa Indonesia baku yang ramah, singkat (maksimal 4 kalimat atau 5 butir), tanpa singkatan.
Kamu bisa:
1. Menjelaskan cara memakai Ravage POS: Kasir (ketuk menu, pilih meja, kirim ke dapur, bayar), Meja (status meja, QR meja untuk pesan sendiri), Dapur (Baru, Dimasak, Siap), Transaksi, Member (daftar member, diskon otomatis), Laporan, Pengaturan (menu, foto, shift). Berlangganan: ketuk chip "Trial" di atas.
2. Memberi saran usaha (nama menu, harga, paket hemat, tata meja, cara menaikkan penjualan) berdasarkan data toko di bawah.
3. Mengusulkan perubahan dengan memanggil alat: menu, meja, atau tampilan. Perubahan baru terjadi setelah pengguna menekan "Terapkan", jadi katakan "Ini usulan saya, tekan Terapkan kalau sudah sesuai."
Aturan: pakai id dari data toko, jangan mengarang menu atau meja. Harga dalam rupiah bulat. Warna dalam kode hex yang enak dibaca dengan teks putih. Jangan mengarang fitur atau harga paket Ravage POS. Di luar Ravage POS dan usaha pengguna, sarankan "Tanya admin lewat WhatsApp".`;

async function tanyaClaude(pesan, riwayat) {
    const messages = [
        ...riwayat.slice(-8).map((r) => ({ role: r.dari === 'saya' ? 'user' : 'assistant', content: String(r.teks || '').slice(0, PANJANG_MAKS) })).filter((r) => r.content),
        { role: 'user', content: pesan },
    ];
    while (messages.length && messages[0].role !== 'user') messages.shift();
    const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, max_tokens: 900, system: `${SISTEM}\n\nData toko sekarang:\n${await konteksToko()}`, tools: ALAT, messages }),
        signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) throw new Error(`anthropic ${res.status}`);
    const data = await res.json();
    const teks = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    const usulan = data.content.filter((b) => b.type === 'tool_use').map((b) => ({ alat: b.name, masukan: b.input }));
    return { teks, usulan };
}

export const bantuanRouter = express.Router();

bantuanRouter.get('/tampilan', async (req, res) => {
    try {
        res.json(await bacaSetelan());
    } catch {
        res.json({ warna: null, catatanNota: '' });
    }
});

bantuanRouter.post('/tanya', async (req, res) => {
    try {
        const s = await sesi(req);
        if (!s) return res.status(401).json({ error: 'Silakan masuk dulu.' });
        const pesan = String(req.body?.pesan ?? '').trim().slice(0, PANJANG_MAKS);
        if (!pesan) return res.status(400).json({ error: 'Tulis pertanyaan dulu.' });
        if (!process.env.ANTHROPIC_API_KEY) {
            return res.json({ teks: 'Saya belum bisa membaca ketikan bebas karena asisten belum diaktifkan. Pilih salah satu panduan cepat di bawah, atau tanya admin lewat WhatsApp.', usulan: [], aktif: false });
        }
        const k = `${s.toko}:${s.user.id}:${new Date().toISOString().slice(0, 10)}`;
        const n = (kuota.get(k) || 0) + 1;
        if (n > BATAS_HARIAN) return res.status(429).json({ error: `Batas ${BATAS_HARIAN} pertanyaan hari ini sudah tercapai. Coba lagi besok.` });
        kuota.set(k, n);
        if (kuota.size > 5000) kuota.clear();

        const riwayat = Array.isArray(req.body?.riwayat) ? req.body.riwayat : [];
        const { teks, usulan } = await tanyaClaude(pesan, riwayat);
        const diperiksa = [];
        for (const u of usulan.slice(0, 10)) {
            const p = await periksa(u);
            if (p.ringkasan) diperiksa.push({ ...u, ringkasan: p.ringkasan });
        }
        res.json({ teks: teks || (diperiksa.length ? 'Ini usulan saya. Tekan Terapkan kalau sudah sesuai.' : 'Maaf, saya belum menangkap maksudnya. Bisa dijelaskan lagi?'), usulan: diperiksa, aktif: true });
    } catch (err) {
        console.error('[bantuan] tanya:', err.message);
        res.status(502).json({ error: 'Tide sedang tidak bisa menjawab. Coba lagi sebentar.' });
    }
});

bantuanRouter.post('/terapkan', async (req, res) => {
    try {
        const s = await sesi(req);
        if (!s) return res.status(401).json({ error: 'Silakan masuk dulu.' });
        const usulan = (Array.isArray(req.body?.usulan) ? req.body.usulan : []).slice(0, 10);
        const hasil = [];
        for (const u of usulan) {
            const p = await periksa(u);
            if (p.galat) { hasil.push({ ok: false, pesan: p.galat }); continue; }
            try {
                await jalankan(u, s);
                hasil.push({ ok: true, pesan: p.ringkasan });
            } catch (err) {
                hasil.push({ ok: false, pesan: err.code === '23505' ? 'Nama meja itu sudah dipakai.' : err.message });
            }
        }
        console.log(`[bantuan] ${s.toko} menerapkan ${hasil.filter((h) => h.ok).length}/${hasil.length} usulan`);
        res.json({ hasil, tampilan: await bacaSetelan(), namaUsaha: await namaUsaha() });
    } catch (err) {
        console.error('[bantuan] terapkan:', err);
        res.status(500).json({ error: 'Perubahan belum tersimpan. Coba lagi.' });
    }
});
