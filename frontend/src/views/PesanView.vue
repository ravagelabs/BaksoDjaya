<script setup>
import { ref, computed, onMounted } from "vue";
import { Minus, Plus, Check, ChevronDown } from "@lucide/vue";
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
const keranjang = ref({}); // id -> qty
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
const isi = computed(() =>
  menu.value.filter((p) => keranjang.value[p.id]).map((p) => ({ ...p, qty: keranjang.value[p.id] })),
);
const jumlah = computed(() => isi.value.reduce((s, p) => s + p.qty, 0));
const total = computed(() => isi.value.reduce((s, p) => s + Number(p.price) * p.qty, 0));

function ubah(id, d) {
  const q = Math.max(0, Math.min(99, (keranjang.value[id] || 0) + d));
  const baru = { ...keranjang.value };
  if (q) baru[id] = q;
  else delete baru[id];
  keranjang.value = baru;
  if (!Object.keys(baru).length) bukaKeranjang.value = false;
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
        items: isi.value.map((p) => ({ product_id: p.id, qty: p.qty })),
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Pesanan belum terkirim.");
    selesai.value = { id: json.data.id, total: total.value };
    keranjang.value = {};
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
        <li v-for="p in terlihat" :key="p.id" class="flex gap-4">
          <img
            v-if="p.picture"
            :src="assetUrl(p.picture)"
            :alt="titleCase(p.name)"
            class="size-24 shrink-0 rounded-2xl bg-[#efe6dc] object-cover"
            loading="lazy"
          />
          <div class="flex min-w-0 flex-1 flex-col justify-center">
            <p class="text-[17px] font-bold leading-snug">{{ titleCase(p.name) }}</p>
            <p v-if="p.description" class="mt-0.5 line-clamp-2 text-[14px] text-muted-foreground">{{ p.description }}</p>
            <div class="mt-2 flex items-center justify-between">
              <span class="tabular text-[16px]">{{ formatRp(p.price) }}</span>
              <div v-if="keranjang[p.id]" class="flex h-10 items-center rounded-xl border">
                <button type="button" class="flex size-10 items-center justify-center text-primary" :aria-label="`Kurangi ${p.name}`" @click="ubah(p.id, -1)"><Minus class="size-4" /></button>
                <span class="tabular w-6 text-center font-semibold">{{ keranjang[p.id] }}</span>
                <button type="button" class="flex size-10 items-center justify-center text-primary" :aria-label="`Tambah ${p.name}`" @click="ubah(p.id, 1)"><Plus class="size-4" /></button>
              </div>
              <button
                v-else
                type="button"
                class="flex size-10 items-center justify-center rounded-xl border bg-card text-primary shadow-xs active:scale-95"
                :aria-label="`Tambah ${p.name}`"
                @click="ubah(p.id, 1)"
              >
                <Plus class="size-5" />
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
          <li v-for="p in isi" :key="p.id" class="flex items-center gap-3 border-b py-3">
            <span class="min-w-0 flex-1 text-[16px] font-semibold">{{ titleCase(p.name) }}</span>
            <div class="flex h-9 items-center rounded-lg border">
              <button type="button" class="flex size-9 items-center justify-center" :aria-label="`Kurangi ${p.name}`" @click="ubah(p.id, -1)"><Minus class="size-4" /></button>
              <span class="tabular w-6 text-center">{{ p.qty }}</span>
              <button type="button" class="flex size-9 items-center justify-center" :aria-label="`Tambah ${p.name}`" @click="ubah(p.id, 1)"><Plus class="size-4" /></button>
            </div>
            <span class="tabular w-24 text-right text-[15px]">{{ formatRp(p.price * p.qty) }}</span>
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
  </div>
</template>
