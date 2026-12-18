<script setup>
import { ref, nextTick, onMounted, computed } from "vue";
import { X, ArrowUp } from "@lucide/vue";
import { api } from "@/lib/api";

// Tide: tombol robot mengambang + panel chat. Pengguna mengetik apa yang mau diubah;
// Tide menjawab, memberi saran, dan mengusulkan perubahan yang baru berlaku setelah "Terapkan".
const props = defineProps({
  namaUser: { type: String, default: "" },
  waLink: { type: String, default: "" },
});
const emit = defineEmits(["berubah"]);

const buka = ref(false);
const sapa = ref(false);
const pesan = ref([]); // { dari: 'tide' | 'saya', teks, usulan?, hasil?, status? }
const ketik = ref("");
const berpikir = ref(false);
const daftar = ref(null);

const SARAN = [
  "Ganti warna aplikasi jadi hijau",
  "Tambah menu Es Jeruk Rp10.000",
  "Tambah 4 meja di teras",
  "Kasih saran harga menu saya",
  "Tulis catatan di bawah nota",
  "Cara berlangganan",
];

const kunciSapa = "tide_sapa_v1";
onMounted(() => {
  let sudah = true;
  try {
    sudah = localStorage.getItem(kunciSapa) === "1";
  } catch {
    // abaikan
  }
  if (!sudah) setTimeout(() => (sapa.value = true), 1500);
});
function tandaiSapa() {
  sapa.value = false;
  try {
    localStorage.setItem(kunciSapa, "1");
  } catch {
    // abaikan
  }
}

const namaDepan = computed(() => (props.namaUser || "").split(" ")[0]);

function bukaPanel() {
  tandaiSapa();
  buka.value = true;
  if (!pesan.value.length) {
    pesan.value.push({
      dari: "tide",
      teks: `Halo${namaDepan.value ? ` ${namaDepan.value}` : ""}, saya Tide. Ketik saja apa yang mau diubah di toko Anda: tampilan, menu dan harga, atau meja. Saya juga bisa kasih saran.`,
    });
  }
  gulir();
}

async function gulir() {
  await nextTick();
  daftar.value?.scrollTo({ top: daftar.value.scrollHeight, behavior: "smooth" });
}

async function kirim(teks = ketik.value) {
  teks = String(teks || "").trim();
  if (!teks || berpikir.value) return;
  ketik.value = "";
  const riwayat = pesan.value.filter((p) => p.teks).map((p) => ({ dari: p.dari, teks: p.teks }));
  pesan.value.push({ dari: "saya", teks });
  berpikir.value = true;
  gulir();
  try {
    const r = await api("/bantuan/tanya", { method: "POST", body: { pesan: teks, riwayat } });
    pesan.value.push({ dari: "tide", teks: r.teks, usulan: r.usulan?.length ? r.usulan : null, status: r.usulan?.length ? "usul" : null });
  } catch (e) {
    pesan.value.push({ dari: "tide", teks: e.message || "Maaf, saya belum bisa menjawab. Coba lagi sebentar." });
  } finally {
    berpikir.value = false;
    gulir();
  }
}

async function terapkan(p) {
  p.status = "jalan";
  try {
    const r = await api("/bantuan/terapkan", { method: "POST", body: { usulan: p.usulan } });
    p.hasil = r.hasil;
    p.status = "selesai";
    if (r.hasil.some((h) => h.ok)) emit("berubah", { tampilan: r.tampilan, namaUsaha: r.namaUsaha, alat: p.usulan.map((u) => u.alat) });
  } catch (e) {
    p.hasil = [{ ok: false, pesan: e.message }];
    p.status = "selesai";
  }
  gulir();
}
function batal(p) {
  p.status = "batal";
}
</script>

<template>
  <div data-onboard-ui class="print:hidden">
    <!-- Sapaan pertama -->
    <Transition name="tide-pop">
      <button
        v-if="sapa && !buka"
        type="button"
        class="fixed right-[84px] bottom-[104px] z-40 max-w-[230px] rounded-2xl rounded-br-md bg-card px-4 py-3 text-left text-[14px] leading-snug shadow-[0_8px_30px_rgba(20,10,40,.16)] md:bottom-[34px]"
        @click="bukaPanel"
      >
        <span class="block font-semibold">Halo, saya Tide 👋</span>
        <span class="text-muted-foreground">Mau ubah apa di toko Anda? Ketuk saya.</span>
      </button>
    </Transition>

    <!-- Tombol mengambang -->
    <button
      v-show="!buka"
      type="button"
      aria-label="Buka Tide, asisten Ravage POS"
      class="tide-fab fixed right-4 bottom-[88px] z-40 grid size-14 place-items-center rounded-full bg-white shadow-[0_10px_28px_rgba(180,20,30,.28)] ring-4 ring-white transition-transform active:scale-95 md:right-6 md:bottom-6"
      @click="bukaPanel"
    >
      <img src="/tide.webp" alt="" class="tide-goyang w-11" />
    </button>

    <!-- Panel -->
    <Transition name="tide-panel">
      <section
        v-if="buka"
        role="dialog"
        aria-label="Tide, asisten Ravage POS"
        class="fixed inset-x-0 bottom-0 z-50 flex max-h-[88dvh] flex-col rounded-t-[24px] bg-card shadow-[0_-10px_40px_rgba(20,10,40,.18)] md:inset-x-auto md:right-6 md:bottom-6 md:h-[620px] md:w-[400px] md:rounded-[24px] md:shadow-[0_20px_60px_rgba(20,10,40,.22)]"
      >
        <header class="flex items-center gap-3 border-b px-4 py-3">
          <span class="grid size-10 shrink-0 place-items-center rounded-full bg-red-50"><img src="/tide.webp" alt="" class="w-8" /></span>
          <div class="min-w-0 flex-1">
            <p class="text-[16px] font-semibold leading-tight">Tide</p>
            <p class="text-[13px] text-muted-foreground">Asisten Ravage POS</p>
          </div>
          <button type="button" aria-label="Tutup" class="grid size-10 place-items-center rounded-full hover:bg-muted" @click="buka = false"><X class="size-5" /></button>
        </header>

        <div ref="daftar" class="min-h-[260px] flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4">
          <template v-for="(p, i) in pesan" :key="i">
            <div v-if="p.dari === 'saya'" class="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2.5 text-[15px] text-primary-foreground">{{ p.teks }}</div>
            <div v-else class="max-w-[90%] space-y-2">
              <div class="w-fit whitespace-pre-line rounded-2xl rounded-bl-md bg-muted px-3.5 py-2.5 text-[15px] leading-relaxed">{{ p.teks }}</div>

              <div v-if="p.usulan" class="rounded-2xl border p-3">
                <p class="text-[13px] font-semibold text-muted-foreground">Usulan perubahan</p>
                <ul class="mt-2 space-y-1.5 text-[14px]">
                  <li v-for="(u, j) in p.usulan" :key="j" class="flex gap-2">
                    <span v-if="p.hasil" :class="p.hasil[j]?.ok ? 'text-emerald-600' : 'text-destructive'">{{ p.hasil[j]?.ok ? "✓" : "✕" }}</span>
                    <span v-else class="text-muted-foreground">•</span>
                    <span>{{ p.hasil && !p.hasil[j]?.ok ? p.hasil[j]?.pesan : u.ringkasan }}</span>
                  </li>
                </ul>
                <div v-if="p.status === 'usul' || p.status === 'jalan'" class="mt-3 grid grid-cols-2 gap-2">
                  <button type="button" class="h-10 rounded-xl border text-[14px] font-medium" :disabled="p.status === 'jalan'" @click="batal(p)">Batal</button>
                  <button type="button" class="h-10 rounded-xl bg-primary text-[14px] font-semibold text-primary-foreground disabled:opacity-60" :disabled="p.status === 'jalan'" @click="terapkan(p)">
                    {{ p.status === "jalan" ? "Menerapkan…" : "Terapkan" }}
                  </button>
                </div>
                <p v-else-if="p.status === 'batal'" class="mt-2 text-[13px] text-muted-foreground">Dibatalkan.</p>
                <p v-else-if="p.status === 'selesai'" class="mt-2 text-[13px] text-muted-foreground">Selesai diterapkan.</p>
              </div>
            </div>
          </template>

          <!-- Tide berlari saat berpikir -->
          <div v-if="berpikir" class="tide-lari" aria-live="polite">
            <div class="lintasan">
              <img src="/tide.webp" alt="" class="pelari" />
              <span class="debu d1" /><span class="debu d2" /><span class="debu d3" />
            </div>
            <p class="text-[13px] text-muted-foreground">Tide sedang mengerjakan…</p>
          </div>

          <div v-if="pesan.length <= 1 && !berpikir" class="flex flex-wrap gap-2 pt-1">
            <button v-for="s in SARAN" :key="s" type="button" class="rounded-full border px-3 py-2 text-[13px] font-medium hover:bg-muted" @click="kirim(s)">{{ s }}</button>
          </div>
        </div>

        <form class="flex items-end gap-2 border-t px-3 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]" @submit.prevent="kirim()">
          <textarea
            v-model="ketik"
            rows="1"
            maxlength="600"
            placeholder="Ketik yang mau diubah…"
            class="max-h-28 min-h-11 flex-1 resize-none rounded-2xl bg-muted px-4 py-2.5 text-[15px] outline-none focus:ring-2 focus:ring-ring/40"
            @keydown.enter.exact.prevent="kirim()"
          />
          <button type="submit" aria-label="Kirim" class="grid size-11 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground disabled:opacity-40" :disabled="!ketik.trim() || berpikir">
            <ArrowUp class="size-5" />
          </button>
        </form>
        <a :href="waLink" target="_blank" rel="noopener" class="pb-3 text-center text-[13px] text-muted-foreground underline">Tanya admin lewat WhatsApp</a>
      </section>
    </Transition>
  </div>
</template>

<style scoped>
.tide-goyang {
  transform-origin: 50% 90%;
  animation: goyang 4.4s cubic-bezier(0.45, 0, 0.55, 1) infinite;
}
@keyframes goyang {
  0%, 100% { transform: rotate(-6deg); }
  50% { transform: rotate(6deg) translateY(-1px); }
}

/* Tide berlari bolak-balik di lintasan, debu kecil di belakangnya */
.tide-lari { display: grid; gap: 6px; }
.lintasan {
  position: relative;
  height: 46px;
  width: 190px;
  border-bottom: 2px dashed color-mix(in srgb, var(--muted-foreground) 35%, transparent);
}
.pelari {
  position: absolute;
  bottom: 2px;
  width: 38px;
  animation: lari 2.4s cubic-bezier(0.45, 0, 0.55, 1) infinite, lompat 0.3s ease-in-out infinite alternate;
}
@keyframes lari {
  0% { left: 0; transform: scaleX(1); }
  48% { left: 150px; transform: scaleX(1); }
  50% { left: 150px; transform: scaleX(-1); }
  98% { left: 0; transform: scaleX(-1); }
  100% { left: 0; transform: scaleX(1); }
}
@keyframes lompat {
  from { bottom: 2px; }
  to { bottom: 9px; }
}
.debu {
  position: absolute;
  bottom: 1px;
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--muted-foreground) 40%, transparent);
  animation: lari 2.4s cubic-bezier(0.45, 0, 0.55, 1) infinite, debu 0.6s ease-out infinite;
}
.d2 { animation-delay: -0.08s, -0.2s; }
.d3 { animation-delay: -0.16s, -0.4s; }
@keyframes debu {
  from { opacity: 0.8; translate: 0 0; scale: 1; }
  to { opacity: 0; translate: -8px -6px; scale: 0.4; }
}

.tide-panel-enter-active { transition: transform 280ms cubic-bezier(0.32, 0.72, 0, 1), opacity 200ms ease-out; }
.tide-panel-leave-active { transition: transform 220ms cubic-bezier(0.32, 0.72, 0, 1), opacity 160ms ease-out; }
.tide-panel-enter-from, .tide-panel-leave-to { transform: translateY(24px) scale(0.98); opacity: 0; }
.tide-pop-enter-active { transition: transform 280ms cubic-bezier(0.23, 1, 0.32, 1), opacity 200ms ease-out; }
.tide-pop-leave-active { transition: opacity 150ms ease-out; }
.tide-pop-enter-from { transform: translateY(8px) scale(0.95); opacity: 0; }
.tide-pop-leave-to { opacity: 0; }

@media (prefers-reduced-motion: reduce) {
  .tide-goyang, .pelari, .debu { animation: none; }
  .pelari { left: 76px; }
  .debu { display: none; }
  .tide-lari p { animation: pudar 1.4s ease-in-out infinite alternate; }
  .tide-panel-enter-from, .tide-panel-leave-to, .tide-pop-enter-from { transform: none; }
}
@keyframes pudar { from { opacity: 0.4; } to { opacity: 1; } }
</style>
