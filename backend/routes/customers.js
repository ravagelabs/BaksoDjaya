import express from 'express';
import {
    getCustomers, addCustomer, updateCustomer, getMembers, getCustomerHistory, getMemberDiscount, setMemberDiscount,
} from '../controllers/customerController.js';

const router = express.Router();
const gagal = (res, err, status = 500) => res.status(status).json({ error: err.message || 'Permintaan gagal' });

router.get('/', async (req, res) => {
    try {
        res.status(200).json({ message: 'Customers retrieved successfully', data: await getCustomers() });
    } catch (err) {
        console.error('Error in GET /customers:', err);
        res.status(500).json({ error: 'Failed to retrieve customers', details: err.message });
    }
});

router.post('/', async (req, res) => {
    try {
        const { name, telp, type, isMember } = req.body;
        res.status(201).json({ message: 'Customer created successfully', data: await addCustomer(name, telp, type, isMember) });
    } catch (err) {
        console.error('Error in POST /customers:', err);
        gagal(res, err, 400);
    }
});

// Pengaturan diskon member (persen)
router.get('/member/diskon', async (req, res) => {
    try { res.json({ data: { pct: await getMemberDiscount() } }); } catch (err) { console.error(err); gagal(res, err); }
});
router.put('/member/diskon', async (req, res) => {
    try { res.json({ data: { pct: await setMemberDiscount(req.body?.pct) } }); } catch (err) { gagal(res, err, 400); }
});

router.get('/member', async (req, res) => {
    try { res.json({ data: await getMembers() }); } catch (err) { console.error(err); gagal(res, err); }
});

router.get('/:id/riwayat', async (req, res) => {
    try { res.json({ data: await getCustomerHistory(Number(req.params.id) || 0) }); } catch (err) { console.error(err); gagal(res, err); }
});

router.patch('/:id', async (req, res) => {
    try {
        const row = await updateCustomer(Number(req.params.id) || 0, req.body ?? {});
        if (!row) return res.status(404).json({ error: 'Pelanggan tidak ditemukan.' });
        res.json({ data: row });
    } catch (err) { gagal(res, err, 400); }
});

export default router;
