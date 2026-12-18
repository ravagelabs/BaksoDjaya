<script setup>
import { ref, computed, watch } from "vue";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { formatRp } from "@/lib/format";
import { useUiStore } from "@/stores/ui";

// Lembar berlangganan: pilih paket -> transfer bank -> menunggu konfirmasi.
// Harga, tujuan transfer, dan status datang dari server; aplikasi hanya mencatat bukti transfer.
const props = defineProps({
  open: { type: Boolean, default: false },
  sisaHari: { type: Number, default: null },
  totalHari: { type: Number, default: 7 },
  waLink: { type: String, default: "" },
});
const emit = defineEmits(["update:open", "terkirim"]);
const ui = useUiStore();

const info = ref(null);
const galat = ref("");
const langkah = ref(1); // 1 pilih, 2 transfer, 3 menunggu
const periode = ref("tahunan");
const paket = ref("pos");
const bukti = ref("");
const buktiNama = ref("");
const kirim = ref(false);

const PAKET_ISI = {
  pos: ["Kasir dan meja", "Layar dapur", "Pesan lewat scan QR", "Laporan penjualan"],
  member: ["Semua isi paket Ravage POS", "Daftar member dengan nomor WhatsApp", "Riwayat belanja tiap member", "Diskon member otomatis di kasir"],
};

watch(
  () => props.open,
  async (buka) => {
    if (!buka) return;
    galat.value = "";
    bukti.value = "";
    buktiNama.value = "";
    try {
      info.value = await api("/trial/bayar");
      const t = info.value.terakhir;
      langkah.value = t?.status === "menunggu" ? 3 : 1;
    } catch (e) {
      galat.value = e.message;
    }
  },
);

const harga = computed(() => info.value?.paket?.[paket.value]?.[periode.value] ?? 0);
const hemat = computed(() => {
  const p = info.value?.paket?.[paket.value];
  return p ? p.bulanan * 12 - p.tahunan : 0;
});
const tujuan = computed(() => info.value?.tujuan ?? null);
const terakhir = computed(() => info.value?.terakhir ?? null);
const progres = computed(() => (props.sisaHari === null ? 0 : Math.min(100, Math.max(0, ((props.totalHari - props.sisaHari) / props.totalHari) * 100))));
const namaPaket = (k) => info.value?.paket?.[k]?.nama ?? "";

async function salin(teks, label) {
  try {
    await navigator.clipboard.writeText(String(teks));
    ui.toast(`${label} disalin`);
  } catch {
    ui.toast("Belum bisa menyalin. Salin manual ya.");
  }
}

// Perkecil foto ke maksimal 1280 px (JPEG) supaya cepat terkirim lewat sinyal HP
async function pilihFoto(e) {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    const url = URL.createObjectURL(file);
    const img = await new Promise((ok, gagal) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = gagal;
      i.src = url;
    });
    const skala = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * skala);
    c.height = Math.round(img.height * skala);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    bukti.value = c.toDataURL("image/jpeg", 0.82);
    buktiNama.value = file.name;
    galat.value = "";
  } catch {
    galat.value = "Foto tidak bisa dibaca. Coba foto lain.";
  }
}

async function kirimBukti() {
  if (!bukti.value) {
    galat.value = "Lampirkan foto bukti transfer dulu.";
    return;
  }
  kirim.value = true;
  galat.value = "";
  try {
    await api("/trial/bayar", { method: "POST", body: { paket: paket.value, periode: periode.value, bukti: bukti.value } });
    info.value = await api("/trial/bayar");
    langkah.value = 3;
    emit("terkirim");
  } catch (e) {
    galat.value = e.message;
  } finally {
    kirim.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="max-h-[92dvh] gap-0 overflow-y-auto p-0 max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none sm:max-w-md"
    >
      <DialogHeader class="px-5 pt-5 pb-3 text-left">
        <p v-if="langkah < 3" class="text-[13px] font-medium text-muted-foreground">Langkah {{ langkah }} dari 3</p>
        <DialogTitle class="text-[22px] font-bold">
          {{ langkah === 1 ? "Pilih paket" : langkah === 2 ? "Transfer pembayaran" : "Terima kasih" }}
        </DialogTitle>
        <DialogDescription class="sr-only">Berlangganan Ravage POS lewat transfer bank</DialogDescription>
      </DialogHeader>

      <div class="space-y-4 px-5 pb-6">
        <p v-if="galat && !info" class="rounded-xl bg-muted p-4 text-[15px]">{{ galat }}</p>

        <!-- Langkah 1: pilih paket -->
        <template v-else-if="info && langkah === 1">
          <div v-if="sisaHari !== null" class="rounded-2xl bg-muted/60 p-4">
            <p class="text-[15px] font-semibold">{{ sisaHari > 0 ? `Masa coba tersisa ${sisaHari} hari` : "Masa coba berakhir" }}</p>
            <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
              <div class="h-full rounded-full bg-primary" :style="{ width: `${progres}%` }" />
            </div>
          </div>

          <div v-if="terakhir?.status === 'ditolak'" class="rounded-2xl bg-amber-50 p-4 text-[14px] text-amber-900">
            <p class="font-semibold">Pembayaran sebelumnya belum bisa kami terima</p>
            <p class="mt-1">{{ terakhir.alasan }}</p>
          </div>

          <div class="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="tablist">
            <button
              v-for="p in ['bulanan', 'tahunan']"
              :key="p"
              role="tab"
              :aria-selected="periode === p"
              class="h-10 rounded-lg text-[14px] font-semibold transition-colors"
              :class="periode === p ? 'bg-card shadow-sm' : 'text-muted-foreground'"
              @click="periode = p"
            >
              {{ p === "bulanan" ? "Bulanan" : "Tahunan" }}
              <span v-if="p === 'tahunan'" class="ml-1 text-[12px] font-medium text-primary">hemat 2 bulan</span>
            </button>
          </div>

          <div class="space-y-3" role="radiogroup">
            <button
              v-for="k in ['pos', 'member']"
              :key="k"
              role="radio"
              :aria-checked="paket === k"
              :disabled="!info.paket[k].tersedia"
              class="w-full rounded-2xl border-2 p-4 text-left transition-colors disabled:opacity-60"
              :class="paket === k ? 'border-primary bg-primary/5' : 'border-border'"
              @click="info.paket[k].tersedia && (paket = k)"
            >
              <div class="flex items-start justify-between gap-3">
                <p class="text-[17px] font-semibold">{{ info.paket[k].nama }}</p>
                <span v-if="!info.paket[k].tersedia" class="shrink-0 whitespace-nowrap rounded-full bg-muted px-2.5 py-1 text-[12px] font-medium text-muted-foreground">Segera hadir</span>
                <span v-else class="size-5 shrink-0 rounded-full border-2" :class="paket === k ? 'border-primary bg-primary shadow-[inset_0_0_0_3px_white]' : 'border-border'" />
              </div>
              <p class="mt-1 text-[22px] font-bold tabular-nums">
                {{ formatRp(info.paket[k][periode]) }}<span class="text-[14px] font-medium text-muted-foreground"> / {{ periode === "bulanan" ? "bulan" : "tahun" }}</span>
              </p>
              <ul class="mt-2 space-y-1 text-[14px] text-muted-foreground">
                <li v-for="i in PAKET_ISI[k]" :key="i">✓ {{ i }}</li>
              </ul>
            </button>
          </div>

          <button class="h-12 w-full rounded-xl bg-primary text-[16px] font-semibold text-primary-foreground" @click="langkah = 2">Lanjut ke pembayaran</button>
          <p class="text-center text-[14px] text-muted-foreground">
            Butuh yang lain?
            <a :href="waLink" target="_blank" rel="noopener" class="font-medium text-primary underline">Hubungi kami</a>
          </p>
        </template>

        <!-- Langkah 2: transfer -->
        <template v-else-if="info && langkah === 2">
          <div class="rounded-2xl bg-muted/60 p-4">
            <p class="text-[13px] text-muted-foreground">{{ namaPaket(paket) }} · {{ periode === "bulanan" ? "Bulanan" : "Tahunan" }}</p>
            <div class="mt-1 flex items-center justify-between gap-3">
              <p class="text-[28px] font-bold tabular-nums">{{ formatRp(harga) }}</p>
              <button class="h-9 rounded-lg border px-3 text-[13px] font-medium" @click="salin(harga, 'Jumlah')">Salin jumlah</button>
            </div>
          </div>

          <div v-if="tujuan" class="space-y-3 rounded-2xl border p-4">
            <div>
              <p class="text-[13px] text-muted-foreground">Bank</p>
              <p class="text-[16px] font-semibold">{{ tujuan.bank }} · {{ tujuan.atasNama }}</p>
            </div>
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-[13px] text-muted-foreground">Nomor rekening</p>
                <p class="text-[20px] font-bold tabular-nums">{{ tujuan.rekening }}</p>
              </div>
              <button class="h-9 shrink-0 rounded-lg border px-3 text-[13px] font-medium" @click="salin(tujuan.rekening, 'Nomor rekening')">Salin</button>
            </div>
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-[13px] text-muted-foreground">Berita transfer</p>
                <p class="truncate text-[16px] font-semibold">{{ info.namaToko }}</p>
              </div>
              <button class="h-9 shrink-0 rounded-lg border px-3 text-[13px] font-medium" @click="salin(info.namaToko, 'Berita transfer')">Salin</button>
            </div>
          </div>
          <div v-else class="rounded-2xl border p-4 text-[15px]">
            <p>Nomor rekening belum bisa ditampilkan di sini. Minta tujuan transfer lewat WhatsApp, lalu kirim buktinya ke nomor yang sama.</p>
            <a :href="waLink" target="_blank" rel="noopener" class="mt-3 flex h-11 items-center justify-center rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground">Minta lewat WhatsApp</a>
          </div>

          <template v-if="tujuan">
            <label class="flex h-12 cursor-pointer items-center justify-center rounded-xl border-2 border-dashed text-[15px] font-medium text-muted-foreground">
              {{ buktiNama ? `✓ ${buktiNama}` : "Unggah foto bukti transfer" }}
              <input type="file" accept="image/*" class="sr-only" @change="pilihFoto" />
            </label>
            <p v-if="galat" class="text-[14px] text-destructive">{{ galat }}</p>
            <button class="h-12 w-full rounded-xl bg-primary text-[16px] font-semibold text-primary-foreground disabled:opacity-50" :disabled="kirim" @click="kirimBukti">
              {{ kirim ? "Mengirim…" : "Saya sudah transfer" }}
            </button>
          </template>
          <button class="h-10 w-full text-[14px] font-medium text-muted-foreground" @click="langkah = 1">Kembali ke pilihan paket</button>
        </template>

        <!-- Langkah 3: menunggu -->
        <template v-else-if="info && langkah === 3">
          <div class="rounded-2xl bg-emerald-50 p-4 text-emerald-900">
            <p class="text-[16px] font-semibold">Bukti transfer terkirim</p>
            <p class="mt-1 text-[14px]">Kami periksa paling lambat 1 hari kerja. Toko Anda tetap bisa dipakai seperti biasa.</p>
          </div>
          <dl v-if="terakhir" class="divide-y rounded-2xl border text-[15px]">
            <div class="flex justify-between p-3"><dt class="text-muted-foreground">Paket</dt><dd class="font-medium">{{ namaPaket(terakhir.paket) }}</dd></div>
            <div class="flex justify-between p-3"><dt class="text-muted-foreground">Periode</dt><dd class="font-medium">{{ terakhir.periode === "bulanan" ? "Bulanan" : "Tahunan" }}</dd></div>
            <div class="flex justify-between p-3"><dt class="text-muted-foreground">Jumlah</dt><dd class="font-medium tabular-nums">{{ formatRp(terakhir.jumlah) }}</dd></div>
            <div class="flex justify-between p-3"><dt class="text-muted-foreground">Status</dt><dd class="font-medium text-amber-700">Menunggu konfirmasi</dd></div>
          </dl>
          <button class="h-12 w-full rounded-xl bg-primary text-[16px] font-semibold text-primary-foreground" @click="emit('update:open', false)">Tutup</button>
        </template>
      </div>
    </DialogContent>
  </Dialog>
</template>
