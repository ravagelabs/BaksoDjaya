<script setup>
import { ref, computed, onMounted } from "vue";
import { Minus, Plus, Check, ChevronDown, X } from "@lucide/vue";
import { formatRp, titleCase, assetUrl } from "@/lib/format";

// Halaman pelanggan setelah scan QR meja. Tanpa login; toko dan meja dibaca dari token ?t=
const API_URL = import.meta.env.VITE_API_URL || "";
const token = new URLSearchParams(window.location.search).get("t") || "";

const loading = ref(true);
const error = ref("");
const meja = ref("");
const toko = ref("");
const menu = ref([]);
const kategori = ref("Semua");
const keranjang = ref([]); // baris: { key, id, name, price, qty, options, note }
const pilihan = ref([]); // modifier toko: { group_name, kind, name, price, categories }
const bukaKeranjang = ref(false);
const nama = ref("");
const catatan = ref("");
const mengirim = ref(false);
const selesai = ref(null); // { id, total }

onMounted(async () => {
  try {
    const res = await fetch(`${API_URL}/pesan/menu?t=${encodeURIComponent(token)}`);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Menu belum bisa dimuat.");
    meja.value = json.meja;
    toko.value = json.toko || "";
    menu.value = json.menu;
    pilihan.value = json.pilihan || [];
    document.title = toko.value ? `Pesan · ${toko.value}` : "Pesan menu";
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
});

const daftarKategori = computed(() => ["Semua", ...new Set(menu.value.map((p) => p.category || "Lainnya"))]);
const terlihat = computed(() =>
  kategori.value === "Semua" ? menu.value : menu.value.filter((p) => (p.category || "Lainnya") === kategori.value),
);
// Grup pilihan per kategori menu (umum: pedas, es, gula, tambahan, dst. sesuai pengaturan toko)
function grupUntuk(p) {
  const grup = new Map();
  for (const m of pilihan.value) {
    if (!m.categories?.includes(p.category)) continue;
    if (!grup.has(m.group_name)) grup.set(m.group_name, { name: m.group_name, kind: m.kind, options: [] });
    grup.get(m.group_name).options.push(m);
  }
  return [...grup.values()];
}

const isi = computed(() => keranjang.value);
const jumlah = computed(() => keranjang.value.reduce((s, l) => s + l.qty, 0));
const total = computed(() => keranjang.value.reduce((s, l) => s + l.price * l.qty, 0));
const jumlahProduk = (id) => keranjang.value.reduce((s, l) => s + (l.id === id ? l.qty : 0), 0);

function tambahBaris(p, qty, options, note) {
  const extras = options.reduce((s, o) => s + (Number(o.price) || 0), 0);
  const key = `${p.id}|${options.map((o) => `${o.group}:${o.name}`).join(",")}|${note}`;
  const ada = keranjang.value.find((l) => l.key === key);
  if (ada) ada.qty = Math.min(99, ada.qty + qty);
  else keranjang.value.push({ key, id: p.id, name: p.name, price: Number(p.price) + extras, qty, options, note });
}

function ubahBaris(key, d) {
  const l = keranjang.value.find((x) => x.key === key);
  if (!l) return;
  l.qty = Math.max(0, Math.min(99, l.qty + d));
  if (!l.qty) keranjang.value = keranjang.value.filter((x) => x.key !== key);
  if (!keranjang.value.length) bukaKeranjang.value = false;
}

// ---- Lembar detail menu ----
const detail = ref(null); // produk yang sedang dibuka
const pilih = ref({}); // grup -> nama (choice) atau Set nama (extra)
const qtyDetail = ref(1);
const catatanItem = ref("");

function buka(p) {
  const awal = {};
  for (const g of grupUntuk(p)) awal[g.name] = g.kind === "choice" ? g.options[0].name : new Set();
  pilih.value = awal;
  qtyDetail.value = 1;
  catatanItem.value = "";
  detail.value = p;
}
function ketuk(p) {
  if (grupUntuk(p).length) buka(p);
  else tambahBaris(p, 1, [], "");
}
function pilihOpsi(g, o) {
  if (g.kind === "choice") pilih.value = { ...pilih.value, [g.name]: o.name };
  else {
    const set = new Set(pilih.value[g.name]);
    set.has(o.name) ? set.delete(o.name) : set.add(o.name);
    pilih.value = { ...pilih.value, [g.name]: set };
  }
}
const terpilih = (g, o) => (g.kind === "choice" ? pilih.value[g.name] === o.name : pilih.value[g.name]?.has(o.name));
const opsiDetail = computed(() => {
  if (!detail.value) return [];
  const hasil = [];
  for (const g of grupUntuk(detail.value))
    for (const o of g.options) if (terpilih(g, o)) hasil.push({ group: g.name, name: o.name, price: Number(o.price) || 0 });
  return hasil;
});
const hargaDetail = computed(() =>
  detail.value ? (Number(detail.value.price) + opsiDetail.value.reduce((s, o) => s + o.price, 0)) * qtyDetail.value : 0,
);
function masukkan() {
  tambahBaris(detail.value, qtyDetail.value, opsiDetail.value, catatanItem.value.trim());
  detail.value = null;
}

async function kirim() {
  if (!isi.value.length || mengirim.value) return;
  mengirim.value = true;
  error.value = "";
  try {
    const res = await fetch(`${API_URL}/pesan/order?t=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        nama: nama.value,
        note: catatan.value,
        items: keranjang.value.map((l) => ({ product_id: l.id, qty: l.qty, note: l.note, options: l.options })),
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Pesanan belum terkirim.");
    selesai.value = { id: json.data.id, total: total.value };
    keranjang.value = [];
    bukaKeranjang.value = false;
  } catch (e) {
    error.value = e.message;
  } finally {
    mengirim.value = false;
  }
}

function pesanLagi() {
  selesai.value = null;
  window.scrollTo({ top: 0 });
}
</script>

<template>
  <div class="min-h-dvh bg-card pb-32 text-foreground">
    <header class="sticky top-0 z-10 border-b bg-card/95 px-5 pt-5 pb-3 backdrop-blur">
      <p class="text-[13px] font-medium text-muted-foreground">{{ toko || "Selamat datang" }}</p>
      <h1 class="text-[28px] font-extrabold leading-tight tracking-tight">{{ meja ? `Meja ${meja}` : "Pesan menu" }}</h1>
      <div v-if="menu.length" class="-mx-5 mt-2 flex gap-1 overflow-x-auto px-4" role="tablist" aria-label="Kategori">
        <button
          v-for="c in daftarKategori"
          :key="c"
          type="button"
          role="tab"
          :aria-selected="kategori === c"
          class="relative h-10 shrink-0 px-3 text-[16px]"
          :class="kategori === c ? 'font-semibold text-primary' : 'text-foreground/70'"
          @click="kategori = c"
        >
          {{ c }}
          <span v-if="kategori === c" class="absolute inset-x-1 bottom-0 h-[3px] rounded-full bg-primary" />
        </button>
      </div>
    </header>

    <!-- Berhasil -->
    <section v-if="selesai" class="flex flex-col items-center px-6 pt-16 text-center">
      <span class="flex size-16 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check class="size-8" /></span>
      <h2 class="mt-5 text-[26px] font-extrabold tracking-tight">Pesanan terkirim</h2>
      <p class="mt-2 text-[16px] text-muted-foreground">Dapur sedang menyiapkan pesanan Anda untuk Meja {{ meja }}. Pembayaran di kasir.</p>
      <p class="tabular mt-5 text-[30px] font-bold">{{ formatRp(selesai.total) }}</p>
      <button type="button" class="mt-8 h-12 rounded-xl border px-6 text-[16px] font-semibold text-primary" @click="pesanLagi">Pesan lagi</button>
    </section>

    <template v-else>
      <p v-if="loading" class="px-5 pt-6 text-[16px] text-muted-foreground">Memuat menu...</p>
      <p v-else-if="error && !menu.length" class="px-5 pt-6 text-[16px] text-destructive">{{ error }}</p>

      <ul class="flex flex-col gap-5 px-5 pt-5">
        <li v-for="p in terlihat" :key="p.id" class="flex gap-4" @click.self="buka(p)">
          <img
            v-if="p.picture"
            :src="assetUrl(p.picture)"
            :alt="titleCase(p.name)"
            class="size-24 shrink-0 cursor-pointer rounded-2xl bg-[#efe6dc] object-cover"
            loading="lazy"
            @click="buka(p)"
          />
          <div class="flex min-w-0 flex-1 flex-col justify-center">
            <p class="cursor-pointer text-[17px] font-bold leading-snug" @click="buka(p)">{{ titleCase(p.name) }}</p>
            <p v-if="p.description" class="mt-0.5 line-clamp-2 text-[14px] text-muted-foreground">{{ p.description }}</p>
            <div class="mt-2 flex items-center justify-between">
              <span class="tabular text-[16px]">{{ formatRp(p.price) }}</span>
              <button
                type="button"
                class="relative flex size-10 items-center justify-center rounded-xl border bg-card text-primary shadow-xs active:scale-95"
                :aria-label="`Tambah ${p.name}`"
                @click="ketuk(p)"
              >
                <Plus class="size-5" />
                <span
                  v-if="jumlahProduk(p.id)"
                  class="tabular absolute -top-2 -right-2 flex size-5 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground"
                >{{ jumlahProduk(p.id) }}</span>
              </button>
            </div>
          </div>
        </li>
      </ul>
    </template>

    <!-- Bilah keranjang -->
    <div v-if="jumlah && !selesai" class="fixed inset-x-0 bottom-0 z-20 border-t bg-card px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div v-if="bukaKeranjang" class="mb-3 max-h-[55dvh] overflow-y-auto">
        <div class="flex items-center justify-between">
          <h2 class="text-[20px] font-extrabold">Pesanan Anda</h2>
          <button type="button" class="flex items-center gap-1 text-[15px] text-muted-foreground" @click="bukaKeranjang = false">Tutup <ChevronDown class="size-4" /></button>
        </div>
        <ul class="mt-2">
          <li v-for="l in keranjang" :key="l.key" class="flex items-center gap-3 border-b py-3">
            <span class="min-w-0 flex-1">
              <span class="block text-[16px] font-semibold">{{ titleCase(l.name) }}</span>
              <span v-if="l.options.length || l.note" class="block text-[13px] text-muted-foreground">
                {{ [l.options.map((o) => o.name).join(", "), l.note].filter(Boolean).join(" · ") }}
              </span>
            </span>
            <div class="flex h-9 items-center rounded-lg border">
              <button type="button" class="flex size-9 items-center justify-center" :aria-label="`Kurangi ${l.name}`" @click="ubahBaris(l.key, -1)"><Minus class="size-4" /></button>
              <span class="tabular w-6 text-center">{{ l.qty }}</span>
              <button type="button" class="flex size-9 items-center justify-center" :aria-label="`Tambah ${l.name}`" @click="ubahBaris(l.key, 1)"><Plus class="size-4" /></button>
            </div>
            <span class="tabular w-24 text-right text-[15px]">{{ formatRp(l.price * l.qty) }}</span>
          </li>
        </ul>
        <input v-model="nama" maxlength="40" placeholder="Nama Anda (opsional)" class="mt-3 h-12 w-full rounded-xl bg-muted px-4 text-[16px] outline-none focus:ring-3 focus:ring-ring/20" />
        <input v-model="catatan" maxlength="160" placeholder="Catatan, mis. tidak pedas (opsional)" class="mt-2 h-12 w-full rounded-xl bg-muted px-4 text-[16px] outline-none focus:ring-3 focus:ring-ring/20" />
        <p v-if="error" class="mt-2 text-[14px] text-destructive">{{ error }}</p>
      </div>
      <button
        type="button"
        class="flex h-14 w-full items-center justify-between rounded-2xl bg-primary px-5 text-[17px] font-semibold text-primary-foreground disabled:opacity-60"
        :disabled="mengirim"
        @click="bukaKeranjang ? kirim() : (bukaKeranjang = true)"
      >
        <span>{{ mengirim ? "Mengirim..." : bukaKeranjang ? "Kirim ke dapur" : `Lihat pesanan · ${jumlah}` }}</span>
        <span class="tabular">{{ formatRp(total) }}</span>
      </button>
    </div>
    <!-- Lembar detail menu: pilihan umum per kategori (pedas, es, gula, tambahan, ...) -->
    <div v-if="detail" class="fixed inset-0 z-30 flex items-end bg-black/40" @click.self="detail = null">
      <div class="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl bg-card pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div class="relative">
          <img v-if="detail.picture" :src="assetUrl(detail.picture)" :alt="titleCase(detail.name)" class="aspect-[4/3] w-full rounded-t-3xl bg-[#efe6dc] object-cover" />
          <button type="button" class="absolute top-3 right-3 flex size-10 items-center justify-center rounded-full bg-card/90 shadow" aria-label="Tutup" @click="detail = null"><X class="size-5" /></button>
        </div>
        <div class="px-5 pt-4">
          <h2 class="text-[24px] font-extrabold leading-tight tracking-tight">{{ titleCase(detail.name) }}</h2>
          <p class="tabular mt-1 text-[17px]">{{ formatRp(detail.price) }}</p>
          <p v-if="detail.description" class="mt-2 text-[15px] text-muted-foreground">{{ detail.description }}</p>

          <div v-for="g in grupUntuk(detail)" :key="g.name" class="mt-5">
            <p class="text-[17px] font-bold">{{ g.name }}</p>
            <p class="text-[13px] text-muted-foreground">{{ g.kind === "choice" ? "Pilih satu" : "Boleh lebih dari satu" }}</p>
            <div class="mt-2 grid grid-cols-2 gap-2">
              <button
                v-for="o in g.options"
                :key="o.name"
                type="button"
                class="flex min-h-12 items-center justify-between gap-2 rounded-xl border px-4 text-left text-[15px]"
                :class="terpilih(g, o) ? 'border-primary bg-primary/5 font-semibold text-primary' : ''"
                @click="pilihOpsi(g, o)"
              >
                <span>{{ o.name }}</span>
                <span v-if="Number(o.price)" class="tabular text-[13px] text-muted-foreground">+{{ formatRp(o.price) }}</span>
              </button>
            </div>
          </div>

          <p class="mt-5 text-[17px] font-bold">Catatan</p>
          <input v-model="catatanItem" maxlength="120" placeholder="Contoh: kuah dipisah" class="mt-2 h-12 w-full rounded-xl bg-muted px-4 text-[16px] outline-none focus:ring-3 focus:ring-ring/20" />

          <div class="mt-5 flex items-center gap-3">
            <div class="flex h-14 items-center rounded-2xl bg-muted px-1">
              <button type="button" class="flex size-12 items-center justify-center" aria-label="Kurangi" @click="qtyDetail = Math.max(1, qtyDetail - 1)"><Minus class="size-5" /></button>
              <span class="tabular w-8 text-center text-[18px] font-semibold">{{ qtyDetail }}</span>
              <button type="button" class="flex size-12 items-center justify-center" aria-label="Tambah" @click="qtyDetail = Math.min(99, qtyDetail + 1)"><Plus class="size-5" /></button>
            </div>
            <button type="button" class="flex h-14 flex-1 items-center justify-between rounded-2xl bg-primary px-5 text-[16px] font-semibold text-primary-foreground" @click="masukkan">
              <span>Tambah</span><span class="tabular">{{ formatRp(hargaDetail) }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
