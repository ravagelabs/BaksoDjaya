<script setup>
import { ref, onMounted, nextTick } from "vue";
import QRCode from "qrcode";
import { Printer, ArrowLeft } from "@lucide/vue";
import { api } from "@/lib/api";
import { OUTLET_NAME } from "@/lib/format";

// Kartu QR per meja untuk dicetak dan ditaruh di meja. Pelanggan scan -> /pesan?t=...
const kartu = ref([]);
const loading = ref(true);
const error = ref("");
const satu = ref(null); // id meja yang dicetak sendiri; null = cetak semua
const cetak = () => {
  satu.value = null;
  window.print();
};
async function cetakSatu(id) {
  satu.value = id;
  await nextTick(); // tunggu kartu lain disembunyikan dulu sebelum dialog cetak
  window.print();
  satu.value = null;
}

onMounted(async () => {
  try {
    const { data } = await api("/pesan/kode");
    kartu.value = await Promise.all(
      data.map(async (m) => {
        const url = `${window.location.origin}/pesan?t=${encodeURIComponent(m.token)}`;
        return { ...m, url, gambar: await QRCode.toDataURL(url, { margin: 1, width: 480, errorCorrectionLevel: "M" }) };
      }),
    );
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="h-full overflow-y-auto overscroll-contain px-4 py-5 md:px-8 md:py-7 print:h-auto print:overflow-visible print:p-0">
    <div class="flex flex-wrap items-center justify-between gap-4 print:hidden">
      <div>
        <RouterLink to="/meja" class="mb-2 inline-flex items-center gap-1.5 text-[14px] text-muted-foreground hover:text-foreground">
          <ArrowLeft class="size-4" /> Ruang makan
        </RouterLink>
        <h1 class="text-[22px] font-bold leading-tight tracking-tight md:text-[28px]">QR pesan di meja</h1>
        <p class="mt-1 text-[13px] text-muted-foreground md:text-[14px]">Cetak, lalu taruh di tiap meja. Pelanggan scan, pilih menu, dan pesanan langsung masuk ke Dapur.</p>
      </div>
      <button
        type="button"
        class="flex h-12 items-center gap-2 rounded-xl bg-primary px-5 text-base font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
        :disabled="!kartu.length"
        @click="cetak"
      >
        <Printer class="size-5" /> Cetak semua
      </button>
    </div>

    <p v-if="loading" class="mt-6 text-[15px] text-muted-foreground">Membuat QR...</p>
    <p v-else-if="error" class="mt-6 text-[15px] text-destructive">{{ error }}</p>
    <p v-else-if="!kartu.length" class="mt-6 text-[15px] text-muted-foreground">Belum ada meja. Tambahkan meja dulu di Pengaturan.</p>

    <div v-else class="mt-6 grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-5 print:mt-0 print:grid-cols-3 print:gap-4">
      <div
        v-for="k in kartu"
        :key="k.id"
        class="flex break-inside-avoid flex-col items-center rounded-2xl border bg-card p-5 text-center print:rounded-xl"
        :class="satu && satu !== k.id ? 'print:hidden' : ''"
      >
        <p class="text-[13px] font-medium uppercase tracking-wide text-muted-foreground">{{ OUTLET_NAME }}</p>
        <p class="mt-1 text-[30px] font-extrabold leading-none tracking-tight">Meja {{ k.code }}</p>
        <img :src="k.gambar" :alt="`QR pesan meja ${k.code}`" class="mt-4 aspect-square w-full max-w-[200px]" />
        <p class="mt-3 text-[15px] font-semibold">Scan untuk pesan</p>
        <p class="text-[13px] text-muted-foreground">Pilih menu dari HP Anda</p>
        <button
          type="button"
          class="mt-4 flex h-10 items-center gap-2 rounded-xl border px-4 text-[14px] font-semibold text-primary hover:bg-muted/60 print:hidden"
          @click="cetakSatu(k.id)"
        >
          <Printer class="size-4" /> Cetak meja {{ k.code }}
        </button>
      </div>
    </div>
  </div>
</template>
