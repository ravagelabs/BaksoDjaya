<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from "vue";
import { useRoute } from "vue-router";
import { X } from "@lucide/vue";
import { api } from "@/lib/api";

// Tur fitur pertama kali (gaya DANA): layar diredupkan, satu tombol disorot, kartu berpanah
// menjelaskannya. Muncul sekali per pengguna di halaman Kasir. Langkah dengan `versi` lebih
// tinggi dari yang sudah dilihat tampil lagi, jadi fitur baru cukup ditambah dengan versi baru.
// Langkah yang targetnya tidak ada di layar (mis. tombol Langganan untuk toko berbayar) dilewati.
const LANGKAH = [
  { versi: 1, target: '[data-tour="menu"] > :first-child', judul: "Pilih menu", isi: "Ketuk menu untuk menambahkannya ke pesanan. Pilihan seperti tingkat pedas muncul otomatis." },
  { versi: 1, target: '[data-tour="ringkasan"]', judul: "Lihat pesanan", isi: "Ketuk bar ini untuk membuka pesanan: pilih meja, kirim ke dapur, lalu bayar." },
  { versi: 1, target: '[data-tour="tipe"]', judul: "Makan di tempat atau dibawa", isi: "Untuk makan di tempat, pilih mejanya supaya pesanan bisa dikirim ke dapur." },
  { versi: 1, target: '[data-tour="aksi"]', judul: "Kirim ke dapur, lalu bayar", isi: "Tombol ini berubah sesuai langkahnya: pilih meja, kirim ke dapur, lalu bayar." },
  { versi: 1, target: '[data-tour="nav-meja"]', judul: "Meja dan QR pesan", isi: "Atur meja dan cetak QR. Pelanggan bisa scan lalu memesan sendiri dari HP-nya." },
  { versi: 1, target: '[data-tour="nav-dapur"]', judul: "Layar dapur", isi: "Semua pesanan dari kasir dan QR masuk ke sini, urut sesuai waktu pesan." },
  { versi: 1, target: '[data-tour="nav-laporan"]', judul: "Laporan penjualan", isi: "Lihat omzet harian, menu terlaris, dan metode pembayaran." },
  { versi: 1, target: '[data-tour="langganan"]', judul: "Lanjut berlangganan", isi: "Kalau cocok, ketuk di sini untuk berlangganan lewat WhatsApp. Data Anda tetap aman." },
];
const VERSI_TERBARU = Math.max(...LANGKAH.map((l) => l.versi));

const props = defineProps({
  userId: { type: [String, Number], required: true },
  ditahan: { type: Boolean, default: false }, // ada layar lain (sambutan, akhiri shift) yang harus selesai dulu
});

const route = useRoute();
const kunciLokal = computed(() => `rw-tur-${props.userId}`);
const dilihat = ref(null); // versi terakhir yang sudah dilihat; null = belum dimuat
const antrean = ref([]); // langkah yang akan ditampilkan
const indeks = ref(0);
const aktif = ref(false);
const kotak = ref(null); // posisi sorotan { x, y, w, h }
const kartu = ref({ x: 0, y: 0, sisi: "bawah", panahX: 0 });
const elKartu = ref(null);
const tombolLanjut = ref(null);

const langkah = computed(() => antrean.value[indeks.value]);
const terakhir = computed(() => indeks.value === antrean.value.length - 1);

function bacaLokal() {
  try {
    return Number(localStorage.getItem(kunciLokal.value)) || 0;
  } catch {
    return 0;
  }
}

onMounted(async () => {
  try {
    const r = await api("/trial/tur");
    dilihat.value = Math.max(r.versi ?? 0, bacaLokal());
  } catch {
    dilihat.value = bacaLokal(); // POS tanpa mode coba gratis: cukup di browser ini
  }
});

async function tandaiSelesai() {
  dilihat.value = VERSI_TERBARU;
  try {
    localStorage.setItem(kunciLokal.value, String(VERSI_TERBARU));
  } catch {
    // penyimpanan browser tidak tersedia
  }
  await api("/trial/tur", { method: "POST", body: { versi: VERSI_TERBARU } }).catch(() => {});
}

// ---- kapan mulai: di Kasir, menu sudah tampil, tidak ada dialog lain ----
const terlihat = (el) => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  // Di bawah layar dan tidak bisa digulir ke sana (mis. panel pesanan tertutup di HP): anggap tidak tampil
  return r.width > 0 && r.height > 0 && r.top < window.innerHeight && getComputedStyle(el).visibility !== "hidden";
};
const adaDialog = () => document.querySelector('[role="dialog"]:not([data-tur]), [aria-modal="true"]:not([data-tur])');

let pemeriksa;
function cobaMulai(daftar) {
  clearInterval(pemeriksa);
  let percobaan = 0;
  pemeriksa = setInterval(() => {
    if (++percobaan > 50) return clearInterval(pemeriksa); // menyerah setelah ±30 detik
    if (props.ditahan || route.path !== "/kasir" || adaDialog()) return;
    if (!terlihat(document.querySelector(LANGKAH[0].target))) return; // menu belum dimuat
    clearInterval(pemeriksa);
    antrean.value = daftar.filter((l) => terlihat(document.querySelector(l.target)));
    if (!antrean.value.length) return;
    indeks.value = 0;
    aktif.value = true;
    perbarui();
  }, 600);
}

watch(
  () => [dilihat.value, props.ditahan, route.path],
  () => {
    if (aktif.value || dilihat.value === null || dilihat.value >= VERSI_TERBARU) return;
    if (!props.ditahan && route.path === "/kasir") cobaMulai(LANGKAH.filter((l) => l.versi > dilihat.value));
  },
  { immediate: true },
);

/** Dipanggil dari menu akun: tampilkan seluruh tur lagi. */
function ulangi() {
  aktif.value = false;
  cobaMulai(LANGKAH);
}
defineExpose({ ulangi });

// ---- posisi sorotan dan kartu ----
const JARAK = 10;
const LEBAR_KARTU = 320;
function perbarui() {
  const el = langkah.value && document.querySelector(langkah.value.target);
  if (!aktif.value) return;
  if (!terlihat(el)) return lanjut(); // target hilang (mis. layar berubah): langkah berikutnya
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (r.top < 64 || r.bottom > vh - 16) el.scrollIntoView({ block: "center", behavior: "instant" });
  const b = el.getBoundingClientRect();
  const pad = 6;
  kotak.value = { x: b.left - pad, y: b.top - pad, w: b.width + pad * 2, h: b.height + pad * 2 };

  const tinggi = elKartu.value?.offsetHeight ?? 190;
  const lebar = Math.min(LEBAR_KARTU, vw - 24);
  const bawah = b.bottom + pad + JARAK + tinggi < vh - 12;
  const x = Math.min(Math.max(12, b.left + b.width / 2 - lebar / 2), vw - lebar - 12);
  const y = bawah ? b.bottom + pad + JARAK + 8 : Math.max(12, b.top - pad - JARAK - 8 - tinggi);
  const panahX = Math.min(Math.max(20, b.left + b.width / 2 - x), lebar - 20);
  kartu.value = { x, y, lebar, sisi: bawah ? "bawah" : "atas", panahX };
}

let detak;
watch(aktif, async (ya) => {
  clearInterval(detak);
  if (!ya) return;
  await nextTick();
  perbarui();
  tombolLanjut.value?.focus();
  detak = setInterval(perbarui, 250);
});
watch(indeks, async () => {
  await nextTick();
  perbarui();
  tombolLanjut.value?.focus();
});
onUnmounted(() => {
  clearInterval(detak);
  clearInterval(pemeriksa);
});

function lanjut() {
  if (terakhir.value) return tutup();
  indeks.value += 1;
}
function tutup() {
  aktif.value = false;
  void tandaiSelesai();
}
// Keyboard tetap jalan walau fokus berpindah ke lapisan gelap: Esc menutup, Enter/panah kanan lanjut
function tombol(e) {
  if (!aktif.value) return;
  if (e.key === "Escape") {
    e.preventDefault();
    tutup();
  } else if (e.key === "ArrowRight" || (e.key === "Enter" && !e.target.closest?.("[data-tur] button"))) {
    e.preventDefault();
    lanjut();
  }
}
watch(aktif, (ya) => (ya ? window.addEventListener("keydown", tombol) : window.removeEventListener("keydown", tombol)));
onUnmounted(() => window.removeEventListener("keydown", tombol));
</script>

<template>
  <div v-if="aktif && langkah && kotak" data-tur data-onboard-ui class="fixed inset-0 z-[60] print:hidden" role="dialog" aria-modal="true" :aria-label="`Tur aplikasi, langkah ${indeks + 1} dari ${antrean.length}`">
    <!-- Lapisan penahan klik + sorotan: kotak transparan dengan bayangan besar meredupkan sisanya -->
    <div class="absolute inset-0" />
    <div
      class="sorotan pointer-events-none absolute rounded-2xl"
      :style="{ left: `${kotak.x}px`, top: `${kotak.y}px`, width: `${kotak.w}px`, height: `${kotak.h}px` }"
    />

    <div
      ref="elKartu"
      class="kartu absolute rounded-2xl bg-card p-5 text-foreground shadow-xl"
      :style="{ left: `${kartu.x}px`, top: `${kartu.y}px`, width: `${kartu.lebar}px` }"
    >
      <span
        class="absolute size-4 rotate-45 bg-card"
        :class="kartu.sisi === 'bawah' ? '-top-2' : '-bottom-2'"
        :style="{ left: `${kartu.panahX - 8}px` }"
        aria-hidden="true"
      />
      <button
        type="button"
        class="absolute top-3 right-3 flex size-8 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/40"
        aria-label="Tutup tur"
        @click="tutup"
      >
        <X class="size-4" />
      </button>
      <p class="pr-8 text-[17px] font-semibold">{{ langkah.judul }}</p>
      <p class="mt-1.5 text-[14px] leading-relaxed text-muted-foreground">{{ langkah.isi }}</p>
      <div class="mt-4 flex items-center justify-between gap-3">
        <button
          v-if="!terakhir"
          type="button"
          class="h-10 rounded-full border px-4 text-[14px] font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/40"
          @click="tutup"
        >
          Lewati
        </button>
        <span v-else class="w-[76px]" />
        <div class="flex gap-1.5" aria-hidden="true">
          <span
            v-for="(_, i) in antrean"
            :key="i"
            class="size-1.5 rounded-full transition-colors"
            :class="i === indeks ? 'bg-primary' : 'bg-muted-foreground/30'"
          />
        </div>
        <button
          ref="tombolLanjut"
          type="button"
          class="h-10 rounded-full bg-primary px-5 text-[14px] font-semibold text-primary-foreground outline-none hover:opacity-90 focus-visible:ring-3 focus-visible:ring-ring/40"
          @click="lanjut"
        >
          {{ terakhir ? "Mengerti" : "Lanjut" }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sorotan {
  box-shadow: 0 0 0 9999px rgb(17 12 28 / 0.6);
  transition: left 300ms var(--ease-out, ease-out), top 300ms var(--ease-out, ease-out), width 300ms var(--ease-out, ease-out),
    height 300ms var(--ease-out, ease-out);
}
.kartu {
  transition: left 300ms var(--ease-out, ease-out), top 300ms var(--ease-out, ease-out);
}
@media (prefers-reduced-motion: reduce) {
  .sorotan,
  .kartu {
    transition: none;
  }
}
</style>
