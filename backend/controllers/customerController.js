import db from "../db/db.js";

export const getCustomers = async () =>
    db.any(`SELECT id, name, telp, type, is_member FROM customer ORDER BY id ASC;`);

export const addCustomer = async (name, telp, type, isMember = false) => {
    if (!name) throw new Error('Customer name is required.');
    return db.one(
        `INSERT INTO customer (name, telp, type, is_member) VALUES ($1, $2, $3, $4)
         RETURNING id, name, telp, type, is_member;`,
        [name, telp || null, type || null, Boolean(isMember)]);
};

/** Ubah nama, telepon, atau status member. */
export const updateCustomer = async (id, { name, telp, isMember }) =>
    db.oneOrNone(
        `UPDATE customer SET name = COALESCE($2, name), telp = COALESCE($3, telp), is_member = COALESCE($4, is_member)
          WHERE id = $1 RETURNING id, name, telp, type, is_member;`,
        [id, name?.trim() || null, telp === undefined ? null : String(telp).trim(), isMember === undefined ? null : Boolean(isMember)]);

/** Daftar member dengan ringkasan belanja (hanya tagihan lunas). */
export const getMembers = async () =>
    db.any(`
        SELECT c.id, c.name, c.telp,
               COUNT(b.id)::int AS visits,
               COALESCE(SUM(b.grand_total), 0)::float AS spent,
               MAX(COALESCE(b.paid_at, b.created_at)) AS last_visit
          FROM customer c LEFT JOIN bill b ON b.customer_id = c.id AND b.status = 'paid'
         WHERE c.is_member
         GROUP BY c.id ORDER BY MAX(COALESCE(b.paid_at, b.created_at)) DESC NULLS LAST, c.name ASC;`);

export const getCustomerHistory = async (id) =>
    db.any(`
        SELECT b.id, b.grand_total::float AS grand_total, b.discount::float AS discount, b.payment_method, COALESCE(b.paid_at, b.created_at) AS paid_at,
               (SELECT string_agg(i.qty || ' x ' || p.name, ', ' ORDER BY i.id) FROM bill_item i JOIN product p ON p.id = i.product_id WHERE i.bill_id = b.id) AS items
          FROM bill b WHERE b.customer_id = $1 AND b.status = 'paid'
         ORDER BY COALESCE(b.paid_at, b.created_at) DESC LIMIT 50;`, [id]);

export const getMemberDiscount = async () => {
    const r = await db.oneOrNone(`SELECT value FROM app_setting WHERE key = 'member_discount_pct'`);
    const n = Number(r?.value);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 10;
};

export const setMemberDiscount = async (pct) => {
    const n = Math.round(Number(pct));
    if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('Diskon member harus antara 0 dan 100 persen.');
    await db.none(`INSERT INTO app_setting (key, value) VALUES ('member_discount_pct', $1)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [String(n)]);
    return n;
};
