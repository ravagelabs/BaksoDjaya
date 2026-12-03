-- Akun untuk modal awal sebelum buka: sewa dibayar di muka, uang jaminan sewa, kasbon karyawan
INSERT INTO fin_account (code, name, type, is_cash, grp, fixed_asset) VALUES
    ('1-1700', 'Sewa dibayar di muka', 'asset', false, null, false),
    ('1-1800', 'Uang jaminan sewa', 'asset', false, null, false),
    ('1-1900', 'Kasbon karyawan', 'asset', false, null, false)
ON CONFLICT (code) DO NOTHING;
