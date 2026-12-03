import express from 'express';
import { auth } from '../auth.js';

/*
 * Pintu dari ravageworks.com: form Masuk di sana mengirim ID + password ke
 * sini (langsung, atau diteruskan app lain lewat redirect 307). Berhasil →
 * sesi Better Auth dipasang dan masuk ke app. Gagal → kembali ke web.
 */
const PINTU_URL = process.env.PINTU_URL || 'https://ravageworks.com';
const router = express.Router();

// Rem sederhana: 10 percobaan per menit per alamat.
const hitung = new Map();
function terlaluSering(ip) {
    const kini = Date.now();
    const c = hitung.get(ip);
    if (!c || kini - c.mulai > 60_000) { hitung.set(ip, { mulai: kini, n: 1 }); return false; }
    c.n += 1;
    return c.n > 10;
}

router.post('/', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    const gagal = (kode) => res.redirect(303, `${PINTU_URL}/?galat=${kode}`);
    const email = String(req.body?.email ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!email || !password) return gagal('sandi');
    const ip = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.ip;
    if (terlaluSering(ip)) return gagal('sering');

    try {
        const hasil = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
        if (!hasil.ok) return gagal('sandi');
        const kuki = hasil.headers.getSetCookie();
        if (kuki.length) res.setHeader('Set-Cookie', kuki);
        return res.redirect(303, '/');
    } catch (e) {
        console.error('[pintu] sign-in failed:', e?.message ?? e);
        return gagal('sandi');
    }
});

export default router;
