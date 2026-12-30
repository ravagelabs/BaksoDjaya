-- Kunci unik per pesanan dari kasir: pembayaran yang dikirim ulang (mis. internet putus) tidak membuat nota kedua
ALTER TABLE bill ADD COLUMN IF NOT EXISTS client_key uuid;
CREATE UNIQUE INDEX IF NOT EXISTS bill_client_key_uniq ON bill (client_key);
