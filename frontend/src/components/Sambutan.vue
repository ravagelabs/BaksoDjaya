<script setup>
import { ref } from "vue";
import { UtensilsCrossed, Wrench, Layers, LayoutDashboard, Check } from "@lucide/vue";
import { api } from "@/lib/api";
import BrandLogo from "@/components/BrandLogo.vue";

// Layar sambutan sekali tampil untuk toko baru: pilih kebutuhan, lalu isi nama usaha.
// Hanya Resto & Kafe yang sudah bisa dipakai; produk lain dicatat sebagai minat pendaftar.
// Kartu dengan `gambar` menampilkan tampilan asli aplikasinya; yang belum punya memakai ikon.
const props = defineProps({
  namaUsaha: { type: String, default: "" },
  totalHari: { type: Number, default: 7 },
});
const emit = defineEmits(["selesai"]);

const PRODUK = [
  { id: "resto", ikon: UtensilsCrossed, nama: "Resto & Kafe", isi: "Kasir, meja, dapur, pesan lewat QR, dan laporan penjualan.", siap: true, gambar: "/brand/preview-resto.webp" },
  { id: "bengkel", ikon: Wrench, nama: "Bengkel", isi: "Antrean servis, estimasi biaya, dan kabar pengerjaan ke pelanggan." },
  { id: "retail-hobi", ikon: Layers, nama: "Toko Kartu & Hobi", isi: "Stok per kartu, harga pasar, titip jual, dan kasir toko." },
  { id: "workspace", ikon: LayoutDashboard, nama: "Workspace Tim", isi: "Tugas, agenda, dan kebiasaan tim dalam satu tempat." },
];

const langkah = ref(1);
const minat = ref([]);
// Nama bawaan "Usaha <nama depan>" hanya tebakan: kosongkan supaya pemilik mengisi nama aslinya
const nama = ref(/^Usaha \S+$/.test(props.namaUsaha) ? "" : props.namaUsaha);
const galat = ref("");
const menyimpan = ref(false);

function pilih(p) {
  if (p.siap) return;
  minat.value = minat.value.includes(p.id) ? minat.value.filter((m) => m !== p.id) : [...minat.value, p.id];
}

async function simpan() {
  galat.value = "";
  if (nama.value.trim().length < 2) {
    galat.value = "Isi nama usaha Anda.";
    return;
  }
  menyimpan.value = true;
  try {
    const hasil = await api("/trial/usaha", { method: "POST", body: { namaUsaha: nama.value.trim(), minat: minat.value } });
    emit("selesai", hasil.namaUsaha);
  } catch (e) {
    galat.value = e.message;
  } finally {
    menyimpan.value = false;
  }
}
</script>

<template>
  <div class="fixed inset-0 z-50 overflow-y-auto bg-card" role="dialog" aria-modal="true" aria-label="Selamat datang">
    <div class="mx-auto flex min-h-full max-w-3xl flex-col px-6 py-10">
      <BrandLogo variant="light" class="!h-8 self-start" />

      <template v-if="langkah === 1">
        <h1 class="mt-10 text-[28px] leading-tight font-semibold">Apa yang ingin Anda kelola?</h1>
        <p class="mt-2 text-[16px] text-muted-foreground">
          Resto & Kafe sudah siap dipakai hari ini. Tandai produk lain yang Anda butuhkan, kami kabari begitu tersedia.
        </p>
        <div class="mt-8 grid gap-4 sm:grid-cols-2">
          <button
            v-for="p in PRODUK"
            :key="p.id"
            type="button"
            class="relative flex min-h-[148px] flex-col overflow-hidden rounded-2xl border p-5 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/40"
            :class="p.siap ? 'border-primary bg-primary/5' : minat.includes(p.id) ? 'border-primary' : 'hover:bg-muted/50'"
            :aria-pressed="p.siap ? undefined : minat.includes(p.id)"
            @click="pilih(p)"
          >
            <img
              v-if="p.gambar"
              :src="p.gambar"
              :alt="`Tampilan ${p.nama}`"
              width="800"
              height="460"
              class="-mx-5 -mt-5 mb-4 block w-[calc(100%+2.5rem)] max-w-none border-b"
            />
            <component :is="p.ikon" v-else class="size-7 text-primary" />
            <p class="text-[18px] font-semibold" :class="p.gambar ? '' : 'mt-3'">{{ p.nama }}</p>
            <p class="mt-1 text-[14px] text-muted-foreground">{{ p.isi }}</p>
            <span
              class="absolute top-4 right-4 flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium shadow-sm"
              :class="p.siap || minat.includes(p.id) ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'"
            >
              <Check v-if="p.siap || minat.includes(p.id)" class="size-3.5" />
              {{ p.siap ? "Siap dipakai" : minat.includes(p.id) ? "Kabari saya" : "Segera hadir" }}
            </span>
          </button>
        </div>
        <button
          type="button"
          class="mt-8 h-12 self-end rounded-full bg-primary px-8 text-[16px] font-semibold text-primary-foreground outline-none hover:opacity-90 focus-visible:ring-3 focus-visible:ring-ring/40"
          @click="langkah = 2"
        >
          Lanjut
        </button>
      </template>

      <form v-else class="flex flex-1 flex-col" @submit.prevent="simpan">
        <h1 class="mt-10 text-[28px] leading-tight font-semibold">Apa nama usaha Anda?</h1>
        <p class="mt-2 text-[16px] text-muted-foreground">
          Nama ini tampil di aplikasi, nota, dan halaman pesan pelanggan. Bisa diganti kapan saja.
        </p>
        <label class="mt-8 text-[14px] font-medium" for="sambutan-nama">Nama usaha</label>
        <input
          id="sambutan-nama"
          v-model="nama"
          type="text"
          maxlength="100"
          autocomplete="organization"
          placeholder="Contoh: Kopi Senja"
          class="mt-2 h-12 rounded-xl border bg-background px-4 text-[16px] outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
        />
        <p v-if="galat" class="mt-2 text-[14px] text-destructive" role="alert">{{ galat }}</p>
        <div class="mt-8 flex items-center justify-between">
          <button type="button" class="h-12 rounded-full px-4 text-[16px] text-muted-foreground hover:text-foreground" @click="langkah = 1">
            Kembali
          </button>
          <button
            type="submit"
            class="h-12 rounded-full bg-primary px-8 text-[16px] font-semibold text-primary-foreground outline-none hover:opacity-90 focus-visible:ring-3 focus-visible:ring-ring/40 disabled:opacity-50"
            :disabled="menyimpan"
          >
            {{ menyimpan ? "Menyimpan…" : `Mulai coba gratis ${totalHari} hari` }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
