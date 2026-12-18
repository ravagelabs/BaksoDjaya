import { bantuanRouter } from './bantuan.js';
import 'dotenv/config'
import express from 'express';
import cors from 'cors';
import billsRouter from './routes/bills.js';
import productsRouter from './routes/products.js'
import customersRouter from './routes/customers.js'
import shiftsRouter from './routes/shifts.js'
import modifiersRouter from './routes/modifiers.js'
import tablesRouter from './routes/tables.js'
import expensesRouter from './routes/expenses.js'
import reportsRouter from './routes/reports.js'
import uploadsRouter, { UPLOAD_DIR } from './routes/uploads.js'
import eventsRouter from './routes/events.js'
import pesanRouter from './routes/pesan.js'
import { auth } from './auth.js';
import { toNodeHandler } from 'better-auth/node';
import { setupTrial } from './trial.js';
import { trialMode } from './lib/tenant.js';
import path from "path";
import { fileURLToPath } from "url";

const app = express();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const url = process.env.DEV_MODE? process.env.DEV_URL : process.env.PROD_URL;

// EXTRA_ORIGINS (opsional, dipisah koma): domain lain yang boleh memanggil API, mis. landing page coba gratis
const origins = [url, ...(process.env.EXTRA_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean)];

app.use(cors({
    origin: origins.length > 1 ? origins : url,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    credentials: true,
}))

// REDIRECT_HOSTS (opsional, dipisah koma): alamat lama yang diteruskan ke PROD_URL
// (path + query ikut, jadi QR meja yang sudah dicetak tetap jalan). Host yang sama
// dengan PROD_URL tidak pernah diteruskan.
const hostUtama = (() => { try { return new URL(url).host; } catch { return ''; } })();
const hostLama = (process.env.REDIRECT_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
app.use((req, res, next) => {
    const host = String(req.headers.host || '').toLowerCase();
    if (req.method !== 'GET' || !hostUtama || host === hostUtama || !hostLama.includes(host)) return next();
    return res.redirect(302, `${url.replace(/\/$/, '')}${req.originalUrl}`);
});

// index.html jangan disimpan browser (HP pelanggan harus selalu dapat versi terbaru);
// file JS/CSS bernama hash boleh disimpan lama.
app.use(express.static(path.join(__dirname, 'dist'), {
    setHeaders: (res, file) => {
        if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
}));

// Foto menu yang di-upload dari halaman Pengaturan
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }));

// Hanya di deployment demo "Coba gratis" (lihat trial.js). POS live tidak menyetel TRIAL_MODE.
if (trialMode) setupTrial(app);
else {
    // POS live: kolom member ditambahkan otomatis (idempotent, hanya menambah) supaya kode baru tidak menabrak skema lama
    void import('./db/db.js').then(async ({ baseDb, pgp }) => {
        try {
            const f = new pgp.QueryFile(path.join(__dirname, 'db/migrations/002_member.sql'), { minify: false });
            await baseDb.none(f);
        } catch (err) {
            console.error('[migrasi] 002_member gagal:', err);
        }
    });
}

app.all('/api/auth/*splat', toNodeHandler(auth));

app.use('/uploads', uploadsRouter);

app.use(express.json());

app.use('/products', productsRouter);

app.use('/bills', billsRouter);

app.use('/customers', customersRouter);

app.use('/shifts', shiftsRouter);

app.use('/modifiers', modifiersRouter);

app.use('/tables', tablesRouter);

// Tide: asisten di aplikasi (jawab, saran, usulan perubahan)
app.use('/bantuan', bantuanRouter);

app.use('/expenses', expensesRouter);

app.use('/reports', reportsRouter);

// Pesan lewat QR meja (pelanggan) + kode QR untuk dicetak (kasir)
app.use('/pesan', pesanRouter);

// Update realtime untuk layar Dapur, Meja, dan Transaksi
app.use('/events', eventsRouter);

app.get('{*splat}', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

app.listen(3000, () => {
        console.log(`Listening on PORT 3000`)
});
