import express from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import db from '../db/db.js';
import { addBill } from '../controllers/billController.js';
import { publish } from '../lib/events.js';
import { currentTenant } from '../lib/tenant.js';

// Pesan lewat QR meja. Pelanggan tidak login: QR berisi token bertanda tangan
// "<toko>.<idMeja>.<tanda>", jadi token tidak bisa dipalsukan untuk meja/toko lain.
// Pesanan langsung masuk antrean Dapur sebagai dine-in di meja itu.
const SECRET = process.env.BETTER_AUTH_SECRET || 'dev-secret';
const tokoSekarang = () => currentTenant()?.schema ?? 'pos';
const tanda = (toko, meja) => createHmac('sha256', SECRET).update(`qr:${toko}:${meja}`).digest('base64url').slice(0, 24);

export const buatToken = (toko, meja) => `${toko}.${meja}.${tanda(toko, meja)}`;

/** Kembalikan { toko, meja } bila token sah, selain itu null. */
export function bacaToken(t) {
    const [toko, meja, sig] = String(t || '').split('.');
    if (!toko || !/^\d+$/.test(meja || '') || !sig) return null;
    const a = Buffer.from(sig), b = Buffer.from(tanda(toko, meja));
    return a.length === b.length && timingSafeEqual(a, b) ? { toko, meja: Number(meja) } : null;
}

const router = express.Router();

// Kasir: token QR untuk semua meja (rute ini butuh sesi toko, lihat trial.js)
router.get('/kode', async (req, res) => {
    try {
        const meja = await db.any('SELECT id, code FROM dining_table ORDER BY sort, code');
        res.json({ data: meja.map((m) => ({ id: m.id, code: m.code, token: buatToken(tokoSekarang(), m.id) })) });
    } catch (err) {
        console.error('[pesan] kode:', err);
        res.status(500).json({ error: 'Gagal membuat kode QR.' });
    }
});

function mejaDariToken(req) {
    const isi = bacaToken(req.query.t);
    return isi && isi.toko === tokoSekarang() ? isi.meja : null;
}

// Pelanggan: menu + nomor meja
router.get('/menu', async (req, res) => {
    try {
        const mejaId = mejaDariToken(req);
        if (!mejaId) return res.status(404).json({ error: 'QR tidak dikenali. Minta bantuan kasir.' });
        const meja = await db.oneOrNone('SELECT id, code FROM dining_table WHERE id = $1', [mejaId]);
        if (!meja) return res.status(404).json({ error: 'Meja tidak ditemukan. Minta bantuan kasir.' });
        const menu = await db.any(
            `SELECT id, name, price, picture, category, description FROM product
             WHERE is_available ORDER BY category NULLS LAST, name`,
        );
        const pilihan = await db.any('SELECT group_name, kind, name, price, categories FROM modifier ORDER BY sort, id');
        res.json({ meja: meja.code, toko: req.namaToko || null, menu, pilihan });
    } catch (err) {
        console.error('[pesan] menu:', err);
        res.status(500).json({ error: 'Menu belum bisa dimuat. Coba lagi.' });
    }
});

// Pelanggan: kirim pesanan. Harga diambil dari database, bukan dari HP pelanggan.
router.post('/order', express.json(), async (req, res) => {
    try {
        const mejaId = mejaDariToken(req);
        if (!mejaId) return res.status(404).json({ error: 'QR tidak dikenali. Minta bantuan kasir.' });
        const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 50) : [];
        const minta = items
            .map((i) => ({
                id: Number(i.product_id),
                qty: Math.min(99, Math.max(0, Math.floor(Number(i.qty) || 0))),
                note: String(i.note || '').slice(0, 120),
                options: Array.isArray(i.options) ? i.options.slice(0, 20) : [],
            }))
            .filter((i) => Number.isInteger(i.id) && i.qty > 0);
        if (!minta.length) return res.status(400).json({ error: 'Keranjang masih kosong.' });

        const produk = await db.any('SELECT id, price, category FROM product WHERE is_available AND id IN ($1:csv)', [minta.map((i) => i.id)]);
        const byId = new Map(produk.map((p) => [p.id, p]));
        const modifier = await db.any('SELECT group_name, kind, name, price, categories FROM modifier');
        // Pilihan dari HP dicocokkan ke tabel modifier (nama + kategori menu); harga tambahan dari database
        const cocokkan = (kategori, opsi) => {
            const hasil = [];
            const grupPilih = new Set();
            for (const o of opsi) {
                const m = modifier.find((x) => x.group_name === o?.group && x.name === o?.name && x.categories?.includes(kategori));
                if (!m) continue;
                if (m.kind === 'choice') {
                    if (grupPilih.has(m.group_name)) continue;
                    grupPilih.add(m.group_name);
                }
                if (hasil.some((h) => h.group === m.group_name && h.name === m.name)) continue;
                hasil.push({ group: m.group_name, name: m.name, price: Number(m.price) || 0 });
            }
            return hasil;
        };
        const billItems = minta
            .filter((i) => byId.has(i.id))
            .map((i) => {
                const p = byId.get(i.id);
                const options = cocokkan(p.category, i.options);
                const tambahan = options.reduce((s, o) => s + o.price, 0);
                return { product_id: i.id, price: Number(p.price) + tambahan, qty: i.qty, note: i.note || null, options };
            });
        if (!billItems.length) return res.status(400).json({ error: 'Menu yang dipilih sedang habis.' });

        const pemilik = await db.oneOrNone(`SELECT id FROM "user" ORDER BY (role = 'owner') DESC, "createdAt" LIMIT 1`);
        if (!pemilik) return res.status(503).json({ error: 'Toko belum siap menerima pesanan.' });

        const nama = String(req.body?.nama || '').trim().slice(0, 40);
        const catatan = String(req.body?.note || '').trim().slice(0, 160);
        const bill = await addBill(
            {
                employeeId: pemilik.id,
                grandTotal: billItems.reduce((s, i) => s + i.price * i.qty, 0),
                tableId: mejaId,
                orderType: 'dine_in',
                guests: null,
                note: ['Pesan lewat QR', nama && `a.n. ${nama}`, catatan].filter(Boolean).join(' · '),
            },
            billItems,
            { sendToKitchen: true },
        );
        const data = { billId: bill.id, kitchenStatus: bill.kitchen_status, status: bill.status };
        publish('kitchen:new', data);
        publish('bill:changed', data);
        res.status(201).json({ data: { id: bill.id, total: bill.grand_total } });
    } catch (err) {
        console.error('[pesan] order:', err);
        res.status(400).json({ error: 'Pesanan belum terkirim. Coba lagi atau panggil pelayan.' });
    }
});

export default router;
