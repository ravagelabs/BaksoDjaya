-- Membership: penanda member, diskon tersimpan di tagihan, dan pengaturan sederhana.
-- Idempotent dan hanya menambah (tidak mengubah data lama).
ALTER TABLE customer ADD COLUMN IF NOT EXISTS is_member boolean NOT NULL DEFAULT false;
ALTER TABLE bill ADD COLUMN IF NOT EXISTS discount integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS app_setting (
    key text PRIMARY KEY,
    value text NOT NULL
);
INSERT INTO app_setting (key, value) VALUES ('member_discount_pct', '10') ON CONFLICT (key) DO NOTHING;
