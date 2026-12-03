import express from 'express';
import db from '../db/db.js';
import { getShifts, addShift, getRunningSummary, deleteShift } from '../controllers/shiftController.js';

const router = express.Router();

// Riwayat shift: akun utama melihat semua, karyawan hanya shift miliknya
router.get('/', async (req, res) => {
    try {
        const isOwner = req.user?.role === 'owner';
        const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
        const from = DATE_RE.test(req.query.from ?? '') ? req.query.from : null;
        const to = DATE_RE.test(req.query.to ?? '') ? req.query.to : from;
        const shifts = await getShifts(isOwner ? null : req.user.id, from, to);
        res.status(200).json({ message: 'Shifts retrieved successfully', data: shifts });
    } catch (err) {
        console.error('Error in GET /shifts:', err);
        res.status(500).json({ error: 'Failed to retrieve shifts', details: err.message });
    }
});

// Awal shift berjalan: sejak login, tapi tidak lebih awal dari shift terakhir yang sudah ditutup,
// dan tidak menyeberang ke hari sebelumnya (login ulang setelah tutup kasir, mis. untuk cetak ulang,
// tidak membuat shift baru yang mulai kemarin malam).
async function runningShiftStart(sessionStart, now) {
    let from = new Date(sessionStart ?? now);
    const last = await db.oneOrNone('SELECT MAX(ended_at) AS t FROM shift');
    if (last?.t && new Date(last.t) > from) from = new Date(last.t);
    const jkt = (d) => new Date(d.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    if (jkt(from) < jkt(now)) from = new Date(`${jkt(now)}T00:00:00+07:00`);
    return from > now ? now : from;
}

// Shift berjalan: penjualan sejak login (sesi) sampai sekarang
router.get('/current', async (req, res) => {
    try {
        const to = new Date();
        const from = await runningShiftStart(req.session?.createdAt, to);
        const summary = await getRunningSummary(from.toISOString(), to.toISOString());
        res.status(200).json({
            message: 'Current shift',
            data: { created_at: from, ended_at: to, employee_name: req.user?.name ?? null, ...summary },
        });
    } catch (err) {
        console.error('Error in GET /shifts/current:', err);
        res.status(500).json({ error: 'Failed to retrieve shifts', details: err.message });
    }
});

router.post('/', async (req, res) => {
    try {
        const { created_at, ended_at } = req.body;
        const newShift = await addShift(created_at, ended_at, req.user?.id);
        return res.status(201).json({ message: 'Shift created successfully', data: newShift });
    } catch (err) {
        console.error('Error in POST /shifts:', err);
        return res.status(400).json({ error: err.message || 'Failed to create shift' });
    }
});

// Hapus riwayat shift: akun utama saja
router.delete('/:id', async (req, res) => {
    try {
        if (req.user?.role !== 'owner') {
            return res.status(403).json({ error: 'Akun ini tidak punya akses ke fitur tersebut.' });
        }
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) return res.status(400).json({ error: 'Shift tidak ditemukan.' });
        await deleteShift(id);
        res.status(200).json({ message: 'Shift deleted' });
    } catch (err) {
        console.error('Error in DELETE /shifts/:id:', err);
        res.status(400).json({ error: err.message || 'Shift gagal dihapus.' });
    }
});

export default router;
