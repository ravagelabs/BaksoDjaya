import db, { pgp } from "../db/db.js";
import { deductForBill, restoreForBill } from "./stockController.js";

const TZ = 'Asia/Jakarta';
const ORDER_TYPES = ['dine_in', 'pickup', 'delivery'];
export const KITCHEN_STATUSES = ['new', 'cooking', 'ready', 'served'];

// Created once at module level (reusable, recommended by pg-promise)
const billItemColumns = new pgp.helpers.ColumnSet(
    [
        'product_id',
        'bill_id',
        'qty',
        'price',
        { name: 'note', def: null },
        { name: 'options', mod: ':json', cast: 'jsonb', def: [] },
        { name: 'discount_pct', def: 0 },
    ],
    { table: 'bill_item' }
);

const cleanText = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

const normalizeItems = (billItems) =>
    billItems.map((item) => ({
        product_id: item.product_id,
        qty: item.qty,
        price: item.price,
        note: cleanText(item.note),
        options: Array.isArray(item.options) ? item.options : [],
        // diskon per item 0-100% (100 = gratis)
        discount_pct: Math.min(100, Math.max(0, Math.round(Number(item.discount_pct) || 0))),
    }));

const buildInsertItemsQuery = (billId, billItems) => {
    const itemsData = normalizeItems(billItems).map((item) => ({ ...item, bill_id: billId }));
    return pgp.helpers.insert(itemsData, billItemColumns);
};

// Field header bill yang dikirim dari kasir, dengan nilai aman
const normalizeHeader = ({ customerId, employeeId, grandTotal, tableId, orderType, guests, note }) => ({
    customerId: customerId || null,
    employeeId,
    grandTotal,
    tableId: tableId || null,
    orderType: ORDER_TYPES.includes(orderType) ? orderType : 'dine_in',
    guests: Number.isInteger(guests) && guests > 0 ? guests : null,
    note: cleanText(note),
});

const BILL_SELECT = `
    SELECT
        b.id AS "billId",
        b.grand_total::float AS grand_total,
        b.employee_id,
        b.customer_id,
        u.name AS employee_name,
        c.name AS customer_name,
        c.type AS customer_type,
        b.status,
        b.payment_method,
        b.created_at,
        b.paid_at,
        b.table_id,
        t.code AS table_code,
        b.order_type,
        b.guests,
        b.note,
        b.kitchen_status,
        b.sent_to_kitchen_at,
        json_agg(
            json_build_object(
                'id', bi.id,
                'product_id', bi.product_id,
                'name', p.name,
                'category', p.category,
                'qty', bi.qty,
                'price', bi.price,
                'discount_pct', bi.discount_pct,
                'note', bi.note,
                'options', bi.options
            )
            ORDER BY bi.id
        ) AS "billItems"
    FROM bill b
    JOIN bill_item bi ON b.id = bi.bill_id
    JOIN "user" u ON b.employee_id = u.id
    LEFT JOIN customer c ON b.customer_id = c.id
    LEFT JOIN dining_table t ON b.table_id = t.id
    JOIN product p ON bi.product_id = p.id
`;

export const getBills = async (billId = null, status = null, from = null, to = from) => {
    const query = `
        ${BILL_SELECT}
        WHERE ($1::int IS NULL OR b.id = $1)
          AND ($2::text IS NULL OR b.status = $2)
          AND b.status <> 'cancelled'
          AND ($3::date IS NULL OR (COALESCE(b.paid_at, b.created_at) AT TIME ZONE '${TZ}')::date BETWEEN $3::date AND COALESCE($4::date, $3::date))
        GROUP BY b.id, u.id, c.id, t.id
        ORDER BY b.id DESC;
    `;

    return await db.any(query, [billId, status, from, to]);
};

// Dapur: tidak ada tombol "selesai" lagi. Pesanan otomatis dianggap selesai begitu struk jadi;
// halaman Dapur hanya menampilkan pesanan masuk 3 jam terakhir (terbaru di atas) untuk dilihat.
export const getKitchenQueue = async () => {
    const query = `
        ${BILL_SELECT}
        WHERE b.kitchen_status IS NOT NULL
          AND b.status IN ('pending', 'paid')
          AND b.sent_to_kitchen_at >= now() - interval '3 hours'
        GROUP BY b.id, u.id, c.id, t.id
        ORDER BY b.sent_to_kitchen_at DESC NULLS LAST, b.id DESC;
    `;

    return await db.any(query);
};

// Batalkan pesanan (hanya akun utama). Pesanan keluar dari dapur, nomornya kembali,
// dan tidak dihitung di penjualan. Data tetap tersimpan dengan siapa dan kapan dibatalkan.
// kitchenOnly: admin hanya boleh membatalkan pesanan yang masih di antrean dapur
export const cancelBill = async (billId, userId, kitchenOnly = false) => db.tx(async (t) => {
    const bill = await t.oneOrNone(
        `UPDATE bill
         SET status = 'cancelled',
             kitchen_status = NULL,
             cancelled_at = now(),
             cancelled_by = $2,
             number_returned_at = COALESCE(number_returned_at, now())
         WHERE id = $1 AND status IN ('pending', 'paid')
           AND (NOT $3 OR status = 'pending' OR kitchen_status IN ('new', 'cooking', 'ready'))
         RETURNING id, status, kitchen_status;`,
        [billId, userId, kitchenOnly]
    );
    if (!bill) {
        throw new Error(kitchenOnly
            ? 'Admin hanya bisa membatalkan pesanan yang belum selesai. Minta akun utama untuk menghapus transaksi ini.'
            : 'Pesanan tidak ditemukan atau sudah dibatalkan.');
    }
    // Stok yang sudah terpotong saat dibayar dikembalikan
    await restoreForBill(t, billId, userId);
    return bill;
});

export const setKitchenStatus = async (billId, kitchenStatus) => {
    if (!KITCHEN_STATUSES.includes(kitchenStatus)) {
        throw new Error(`kitchenStatus must be one of: ${KITCHEN_STATUSES.join(', ')}`);
    }

    const bill = await db.oneOrNone(
        `UPDATE bill
         SET kitchen_status = $1,
             sent_to_kitchen_at = COALESCE(sent_to_kitchen_at, now()),
             -- "Sudah diambil": pelanggan menukar pager dengan pesanannya, jadi nomor otomatis kembali
             -- (hanya untuk pesanan lunas; yang belum bayar tetap memegang nomornya)
             number_returned_at = CASE
                 WHEN $1 = 'served' AND table_id IS NOT NULL AND status = 'paid'
                     THEN COALESCE(number_returned_at, now())
                 ELSE number_returned_at
             END
         WHERE id = $2
         RETURNING id, kitchen_status, sent_to_kitchen_at;`,
        [kitchenStatus, billId]
    );

    if (!bill) throw new Error(`Bill #${billId} not found.`);
    return bill;
};

// Masuk antrean dapur hanya sekali; bill yang sudah di dapur tidak di-reset statusnya
const SEND_TO_KITCHEN_SQL = `
    UPDATE bill
    SET kitchen_status = 'served', sent_to_kitchen_at = now()
    WHERE id = $1 AND kitchen_status IS NULL;
`;

export const addBill = async (fields, billItems, { sendToKitchen = false, clientKey = null, conn = db } = {}) => {
    const h = normalizeHeader(fields);

    if (!h.employeeId || h.grandTotal === undefined) {
        throw new Error('employeeId and grandTotal are required.');
    }

    if (!billItems || !Array.isArray(billItems) || billItems.length === 0) {
        throw new Error('billItems must be a non-empty array.');
    }

    return await conn.tx(async (t) => {
        const insertBillQuery = `
            INSERT INTO bill (customer_id, employee_id, grand_total, status, payment_method,
                              table_id, order_type, guests, note, client_key)
            VALUES ($1, $2, $3, 'pending', NULL, $4, $5, $6, $7, $8)
            RETURNING id, customer_id, employee_id, grand_total, status, payment_method, created_at,
                      table_id, order_type, guests, note, kitchen_status;
        `;

        const bill = await t.one(insertBillQuery, [
            h.customerId, h.employeeId, h.grandTotal, h.tableId, h.orderType, h.guests, h.note, clientKey,
        ]);

        const createdItems = await t.any(
            buildInsertItemsQuery(bill.id, billItems) + ' RETURNING *'
        );

        if (sendToKitchen) await t.none(SEND_TO_KITCHEN_SQL, [bill.id]);

        return {
            ...bill,
            kitchen_status: sendToKitchen ? 'served' : bill.kitchen_status,
            items: createdItems
        };
    });
};

export const saveBill = async (billId, fields, billItems, { sendToKitchen = false, conn = db } = {}) => {
    if (!billId) {
        throw new Error('billId is required.');
    }

    if (!billItems || !Array.isArray(billItems) || billItems.length === 0) {
        throw new Error('billItems must be a non-empty array.');
    }

    const h = normalizeHeader(fields);

    return await conn.tx(async (t) => {
        // Update bill header only if it is still pending
        const updateBillQuery = `
            UPDATE bill
            SET customer_id = $1,
                employee_id = $2,
                grand_total = $3,
                table_id = $4,
                order_type = $5,
                guests = $6,
                note = $7
            WHERE id = $8 AND status = 'pending'
            RETURNING id, customer_id, employee_id, grand_total, status, payment_method, created_at,
                      table_id, order_type, guests, note, kitchen_status;
        `;

        const bill = await t.oneOrNone(updateBillQuery, [
            h.customerId, h.employeeId, h.grandTotal, h.tableId, h.orderType, h.guests, h.note, billId,
        ]);

        if (!bill) {
            throw new Error(`Bill with ID ${billId} was not found or is already finalized.`);
        }

        // Delete existing items for this bill
        await t.none(`DELETE FROM bill_item WHERE bill_id = $1;`, [billId]);

        // Re-insert new set of bill items
        const updatedItems = await t.any(
            buildInsertItemsQuery(billId, billItems) + ' RETURNING *'
        );

        if (sendToKitchen) await t.none(SEND_TO_KITCHEN_SQL, [billId]);

        return {
            ...bill,
            kitchen_status: sendToKitchen && !bill.kitchen_status ? 'served' : bill.kitchen_status,
            items: updatedItems
        };
    });
};

export const finalizeBill = async (billId, fields, paymentMethod, billItems, { conn = db } = {}) => {
    if (!billId || !paymentMethod) {
        throw new Error('billId and paymentMethod are required to finalize a bill.');
    }

    const h = normalizeHeader(fields);

    return await conn.tx(async (t) => {
        if (Array.isArray(billItems) && billItems.length > 0) {
            await t.none(`DELETE FROM bill_item WHERE bill_id = $1;`, [billId]);
            await t.none(buildInsertItemsQuery(billId, billItems));
        }

        // Pesanan yang langsung dibayar tanpa lewat "Kirim ke dapur" tetap masuk antrean dapur
        const finalizeQuery = `
            UPDATE bill
            SET status = 'paid',
                payment_method = $1::payment_method,
                grand_total = $2,
                customer_id = $3,
                employee_id = $4,
                table_id = $5,
                order_type = $6,
                guests = $7,
                note = $8,
                paid_at = now(),
                kitchen_status = COALESCE(kitchen_status, 'served'),
                sent_to_kitchen_at = COALESCE(sent_to_kitchen_at, now())
            WHERE id = $9 AND status = 'pending'
            RETURNING id, customer_id, employee_id, grand_total, status, payment_method, created_at,
                      paid_at, table_id, order_type, guests, note, kitchen_status;
        `;

        const finalizedBill = await t.oneOrNone(finalizeQuery, [
            paymentMethod,
            h.grandTotal,
            h.customerId,
            h.employeeId,
            h.tableId,
            h.orderType,
            h.guests,
            h.note,
            billId
        ]);

        if (!finalizedBill) {
            throw new Error(`Finalization failed: Bill #${billId} was not found or is already completed/cancelled.`);
        }

        // Potong stok barang sesuai pemakaian tiap menu
        await deductForBill(t, billId, h.employeeId);

        const items = await t.any(
            `SELECT * FROM bill_item WHERE bill_id = $1 ORDER BY id ASC;`,
            [billId]
        );

        return {
            ...finalizedBill,
            items
        };
    });
};

// ---- Anti nota dobel ----
// Kasir mengirim clientKey yang sama selama pesanannya masih sama. Kalau balasan pertama tidak sampai
// (internet putus) dan tombol ditekan lagi, server mengembalikan nota yang sudah ada, bukan membuat yang baru.
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const cleanClientKey = (v) => (typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : null);

const itemsSignature = (items) =>
    normalizeItems(items)
        .map((i) => JSON.stringify([
            Number(i.product_id), Number(i.qty), Number(i.price), i.note, i.discount_pct,
            i.options.map((o) => [o.group ?? null, o.name ?? null]),
        ]))
        .sort()
        .join('\n');

const conflict = (message) => Object.assign(new Error(message), { status: 409 });

const lockBill = (t, { billId, clientKey }) =>
    billId
        ? t.oneOrNone('SELECT id, status, payment_method, grand_total::float AS grand_total FROM bill WHERE id = $1 FOR UPDATE;', [billId])
        : t.oneOrNone('SELECT id, status, payment_method, grand_total::float AS grand_total FROM bill WHERE client_key = $1 FOR UPDATE;', [clientKey]);

// Permintaan dengan kunci sama antre satu per satu, jadi dua ketukan bersamaan pun aman
const lockKey = (t, clientKey) =>
    t.one('SELECT pg_advisory_xact_lock(hashtextextended($1, 0)) IS NULL AS ok;', [clientKey]);

const alreadyDone = (bill) =>
    conflict(
        bill.status === 'paid'
            ? `Pesanan ini sudah tersimpan lunas sebagai nota ${bill.id}. Cek menu Transaksi. Untuk pesanan baru, kosongkan kasir dulu.`
            : `Nota ${bill.id} untuk pesanan ini sudah dibatalkan. Kosongkan kasir, lalu buat pesanan baru.`
    );

// Bayar satu pesanan tepat satu kali. replayed = true kalau nota ini sudah lunas dari permintaan sebelumnya.
export const payBill = async ({ billId, clientKey, fields, paymentMethod, billItems }) =>
    db.tx(async (t) => {
        if (!billId && clientKey) await lockKey(t, clientKey);
        const existing = billId || clientKey ? await lockBill(t, { billId, clientKey }) : null;

        if (existing && existing.status !== 'pending') {
            const items = await t.any('SELECT * FROM bill_item WHERE bill_id = $1 ORDER BY id;', [existing.id]);
            const same =
                existing.status === 'paid' &&
                existing.payment_method === paymentMethod &&
                existing.grand_total === Number(fields.grandTotal) &&
                Array.isArray(billItems) &&
                itemsSignature(items) === itemsSignature(billItems);
            if (!same) throw alreadyDone(existing);
            const bill = await t.one('SELECT * FROM bill WHERE id = $1;', [existing.id]);
            return { bill: { ...bill, items }, replayed: true };
        }

        const id = existing?.id ?? billId ?? (await addBill(fields, billItems, { clientKey, conn: t })).id;
        return { bill: await finalizeBill(id, fields, paymentMethod, billItems, { conn: t }), replayed: false };
    });

// Simpan pesanan baru (draft / kirim ke dapur) tepat satu kali
export const createBill = async ({ clientKey, fields, billItems, sendToKitchen }) => {
    if (!clientKey) return addBill(fields, billItems, { sendToKitchen });
    return db.tx(async (t) => {
        await lockKey(t, clientKey);
        const existing = await lockBill(t, { clientKey });
        if (!existing) return addBill(fields, billItems, { sendToKitchen, clientKey, conn: t });
        if (existing.status !== 'pending') throw alreadyDone(existing);
        return saveBill(existing.id, fields, billItems, { sendToKitchen, conn: t });
    });
};

export const getSalesSummary = async (from, to) => {
    const query = `
        SELECT
            COALESCE(SUM(grand_total) FILTER (WHERE LOWER(payment_method::text) = 'cash'), 0)::float AS cash,
            COALESCE(SUM(grand_total) FILTER (WHERE LOWER(payment_method::text) = 'card'), 0)::float AS card,
            COALESCE(SUM(grand_total) FILTER (WHERE LOWER(payment_method::text) = 'qris'), 0)::float AS qris,
            COALESCE(SUM(grand_total) FILTER (WHERE LOWER(payment_method::text) = 'transfer'), 0)::float AS transfer,
            COALESCE(SUM(grand_total) FILTER (WHERE LOWER(payment_method::text) = 'gofood'), 0)::float AS gofood,
            COALESCE(SUM(grand_total) FILTER (WHERE LOWER(payment_method::text) = 'grabfood'), 0)::float AS grabfood,
            COALESCE(SUM(grand_total), 0)::float AS total
        FROM bill
        WHERE payment_method IS NOT NULL
          AND status = 'paid'
          AND COALESCE(paid_at, created_at) >= $1::timestamptz
          AND COALESCE(paid_at, created_at) <= $2::timestamptz;
    `;

    return await db.one(query, [from, to]);
};
