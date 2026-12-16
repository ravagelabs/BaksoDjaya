<script setup>
import { ref, computed, onMounted } from "vue";
import { api } from "@/lib/api";
import { useUiStore } from "@/stores/ui";
import { formatRp } from "@/lib/format";

// Daftar pendaftar Ravage POS untuk pemilik: siapa yang mencoba, siapa yang sudah langganan,
// dan tombol untuk memperpanjang / mengaktifkan langganan setelah pembayaran diterima.
const ui = useUiStore();
const rows = ref([]);
const memuat = ref(true);
const galat = ref("");
const sibuk = ref("");

async function muat() {
  galat.value = "";
  try {
    rows.value = await api("/trial/admin/daftar");
  } catch (e) {
    galat.value = e.message === "Not found" ? "Halaman ini hanya untuk pemilik Ravage POS." : e.message;
  } finally {
    memuat.value = false;
  }
}
onMounted(muat);

// Pembayaran transfer: yang menunggu di atas, dengan bukti, Terima, dan Tolak
const bayar = ref([]);
const bukaBukti = ref("");
const menunggu = computed(() => bayar.value.filter((b) => b.status === "menunggu"));
async function muatBayar() {
  try {
    bayar.value = await api("/trial/admin/pembayaran");
  } catch {
    bayar.value = [];
  }
}
onMounted(muatBayar);
async function putus(b, aksi) {
  let alasan = "";
  if (aksi === "tolak") {
    alasan = (window.prompt(`Alasan singkat penolakan untuk ${b.nama_usaha} (tampil ke pemilik toko):`) || "").trim();
    if (!alasan) return;
  } else if (!window.confirm(`Terima pembayaran ${formatRp(b.jumlah)} dari ${b.nama_usaha} dan aktifkan langganannya?`)) return;
  sibuk.value = `b${b.id}`;
  try {
    await api("/trial/admin/pembayaran/putus", { method: "POST", body: { id: b.id, aksi, alasan } });
    ui.toast(aksi === "terima" ? `${b.nama_usaha}: langganan aktif` : `${b.nama_usaha}: pembayaran ditolak`);
    await Promise.all([muat(), muatBayar()]);
  } catch (e) {
    ui.toast(e.message);
  } finally {
    sibuk.value = "";
  }
}

const tgl = (v) => (v ? new Date(v).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" }) : "-");
const aktif = (r) => r.status === "active" && r.habis && new Date(r.habis) > new Date();
const label = (r) => (!aktif(r) ? "Habis" : r.paket === "langganan" ? "Langganan" : "Uji coba");
const warna = (r) =>
  !aktif(r) ? "bg-muted text-muted-foreground" : r.paket === "langganan" ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground";

const ringkas = computed(() => ({
  total: rows.value.length,
  coba: rows.value.filter((r) => aktif(r) && r.paket !== "langganan").length,
  langganan: rows.value.filter((r) => aktif(r) && r.paket === "langganan").length,
  habis: rows.value.filter((r) => !aktif(r)).length,
}));

async function ubah(r, aksi, hari) {
  const teks = aksi === "langganan" ? `Aktifkan langganan ${hari} hari untuk ${r.nama_usaha}?` : `Tambah ${hari} hari untuk ${r.nama_usaha}?`;
  if (!window.confirm(teks)) return;
  sibuk.value = r.id;
  try {
    const baru = await api("/trial/admin/ubah", { method: "POST", body: { id: r.id, aksi, hari } });
    Object.assign(r, baru);
    ui.toast(`${r.nama_usaha}: aktif sampai ${tgl(r.habis)}`);
  } catch (e) {
    ui.toast(e.message);
  } finally {
    sibuk.value = "";
  }
}

const wa = (hp) => `https://wa.me/${String(hp).replace(/\D/g, "").replace(/^0/, "62")}`;
</script>

<template>
  <div class="h-full overflow-y-auto p-6">
    <h1 class="text-[22px] font-semibold">Pelanggan Ravage POS</h1>
    <p v-if="galat" class="mt-4 text-[15px] text-muted-foreground">{{ galat }}</p>
    <p v-else-if="memuat" class="mt-4 text-[15px] text-muted-foreground">Memuat…</p>
    <template v-else>
      <p class="mt-1 text-[15px] text-muted-foreground">
        {{ ringkas.total }} pendaftar · {{ ringkas.coba }} uji coba · {{ ringkas.langganan }} langganan · {{ ringkas.habis }} habis
      </p>
      <section v-if="menunggu.length" class="mt-5 space-y-3">
        <h2 class="text-[17px] font-semibold">Menunggu konfirmasi ({{ menunggu.length }})</h2>
        <div v-for="b in menunggu" :key="b.id" class="flex flex-wrap items-center gap-3 rounded-xl border bg-amber-50/50 p-4">
          <div class="min-w-0 flex-1">
            <p class="font-medium">{{ b.nama_usaha }} · {{ formatRp(b.jumlah) }}</p>
            <p class="text-[14px] text-muted-foreground">
              {{ b.paket === "member" ? "POS + Membership" : "POS" }} · {{ b.periode }} · {{ tgl(b.dibuat_at) }} · {{ b.email }}
            </p>
          </div>
          <button class="h-9 rounded-lg border px-3 text-[13px] font-medium" @click="bukaBukti = bukaBukti === b.id ? '' : b.id">
            {{ bukaBukti === b.id ? "Tutup bukti" : "Lihat bukti" }}
          </button>
          <button class="h-9 rounded-lg bg-primary px-3 text-[13px] font-semibold text-primary-foreground disabled:opacity-50" :disabled="sibuk === `b${b.id}`" @click="putus(b, 'terima')">Terima</button>
          <button class="h-9 rounded-lg border px-3 text-[13px] font-medium disabled:opacity-50" :disabled="sibuk === `b${b.id}`" @click="putus(b, 'tolak')">Tolak</button>
          <img v-if="bukaBukti === b.id" :src="`/trial/admin/pembayaran/${b.id}/bukti`" alt="Bukti transfer" class="max-h-[60vh] w-full rounded-lg border object-contain" />
        </div>
      </section>
      <div class="mt-5 overflow-x-auto rounded-xl border">
        <table class="w-full min-w-[820px] text-left text-[14px]">
          <thead class="bg-muted/60 text-muted-foreground">
            <tr>
              <th class="px-4 py-3 font-medium">Usaha</th>
              <th class="px-4 py-3 font-medium">Kontak</th>
              <th class="px-4 py-3 font-medium">Daftar</th>
              <th class="px-4 py-3 font-medium">Status</th>
              <th class="px-4 py-3 font-medium">Aktif sampai</th>
              <th class="px-4 py-3 font-medium">Tindakan</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" class="border-t align-top">
              <td class="px-4 py-3">
                <p class="font-medium">{{ r.nama_usaha }}</p>
                <p class="text-muted-foreground">{{ r.nama }}</p>
                <p v-if="r.minat" class="mt-1 text-[13px] text-primary">Minat juga: {{ r.minat.replaceAll(",", ", ") }}</p>
              </td>
              <td class="px-4 py-3">
                <p>{{ r.email }}</p>
                <a v-if="r.no_hp" :href="wa(r.no_hp)" target="_blank" rel="noopener" class="text-primary underline">{{ r.no_hp }}</a>
                <p v-else class="text-muted-foreground">{{ r.via_google ? "Daftar lewat Google" : "-" }}</p>
              </td>
              <td class="px-4 py-3 tabular-nums">{{ tgl(r.daftar) }}</td>
              <td class="px-4 py-3">
                <span class="rounded-full px-2.5 py-1 text-[13px] font-medium" :class="warna(r)">{{ label(r) }}</span>
              </td>
              <td class="px-4 py-3 tabular-nums">{{ tgl(r.habis) }}</td>
              <td class="px-4 py-3">
                <div class="flex flex-wrap gap-2">
                  <button
                    class="h-9 rounded-lg bg-primary px-3 text-[13px] font-semibold text-primary-foreground disabled:opacity-50"
                    :disabled="sibuk === r.id"
                    @click="ubah(r, 'langganan', 30)"
                  >
                    {{ r.paket === "langganan" ? "Perpanjang 30 hari" : "Aktifkan langganan" }}
                  </button>
                  <button
                    v-if="r.paket !== 'langganan'"
                    class="h-9 rounded-lg border px-3 text-[13px] font-medium disabled:opacity-50"
                    :disabled="sibuk === r.id"
                    @click="ubah(r, 'perpanjang', 7)"
                  >
                    + 7 hari coba
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="!rows.length">
              <td colspan="6" class="px-4 py-8 text-center text-muted-foreground">Belum ada pendaftar.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
