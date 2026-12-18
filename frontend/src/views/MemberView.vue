<script setup>
import { ref, computed, onMounted } from "vue";
import { Search, Plus } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { formatRp, dateTime, shortDate } from "@/lib/format";
import { useOrderStore } from "@/stores/order";
import { useUiStore } from "@/stores/ui";

// Daftar member: cari, tambah, lihat riwayat belanja, dan atur persen diskon.
const ui = useUiStore();
const order = useOrderStore();
const members = ref([]);
const memuat = ref(true);
const galat = ref("");
const cari = ref("");

async function muat() {
  try {
    members.value = (await api("/customers/member")).data;
    galat.value = "";
  } catch (e) {
    galat.value = e.message;
  } finally {
    memuat.value = false;
  }
}
onMounted(muat);

const tampil = computed(() => {
  const q = cari.value.trim().toLowerCase();
  return members.value.filter((m) => !q || m.name.toLowerCase().includes(q) || String(m.telp ?? "").includes(q));
});
const wa = (hp) => `https://wa.me/${String(hp).replace(/\D/g, "").replace(/^0/, "62")}`;

// ---- Tambah member ----
const bukaTambah = ref(false);
const nama = ref("");
const telp = ref("");
const menyimpan = ref(false);
const galatForm = ref("");
function bukaForm() {
  nama.value = "";
  telp.value = "";
  galatForm.value = "";
  bukaTambah.value = true;
}
async function simpan() {
  if (!nama.value.trim() || !telp.value.trim()) {
    galatForm.value = "Nama dan nomor WhatsApp wajib diisi.";
    return;
  }
  menyimpan.value = true;
  try {
    await api("/customers", { method: "POST", body: { name: nama.value.trim(), telp: telp.value.trim(), type: "dine_in", isMember: true } });
    bukaTambah.value = false;
    ui.toast("Member ditambahkan");
    await muat();
  } catch (e) {
    galatForm.value = e.message;
  } finally {
    menyimpan.value = false;
  }
}

// ---- Riwayat belanja ----
const dipilih = ref(null);
const riwayat = ref([]);
const memuatRiwayat = ref(false);
async function buka(m) {
  dipilih.value = m;
  riwayat.value = [];
  memuatRiwayat.value = true;
  try {
    riwayat.value = (await api(`/customers/${m.id}/riwayat`)).data;
  } catch (e) {
    ui.toast(e.message);
  } finally {
    memuatRiwayat.value = false;
  }
}
async function cabutMember(m) {
  if (!window.confirm(`Hapus status member ${m.name}? Riwayat belanjanya tetap tersimpan.`)) return;
  try {
    await api(`/customers/${m.id}`, { method: "PATCH", body: { isMember: false } });
    dipilih.value = null;
    await muat();
  } catch (e) {
    ui.toast(e.message);
  }
}

// ---- Diskon member ----
const pctBaru = ref(null);
const menyimpanPct = ref(false);
async function simpanPct() {
  menyimpanPct.value = true;
  try {
    const r = await api("/customers/member/diskon", { method: "PUT", body: { pct: pctBaru.value } });
    order.memberPct = r.data.pct;
    pctBaru.value = null;
    ui.toast(`Diskon member ${r.data.pct}%`);
  } catch (e) {
    ui.toast(e.message);
  } finally {
    menyimpanPct.value = false;
  }
}
</script>

<template>
  <div class="h-full overflow-y-auto overscroll-contain px-4 py-5 md:px-8 md:py-7">
    <div class="flex items-center justify-between gap-3">
      <h1 class="text-[22px] font-bold md:text-[28px]">Member</h1>
      <Button class="h-10 rounded-xl text-[15px]" @click="bukaForm"><Plus class="size-4" /> Tambah member</Button>
    </div>

    <div class="mt-4 grid grid-cols-[1fr_auto_auto] items-center gap-x-3 gap-y-1 rounded-2xl bg-muted/50 p-4">
      <p class="col-span-3 text-[15px] font-semibold">Diskon member: {{ order.memberPct }}%</p>
      <p class="text-[13px] leading-snug text-muted-foreground">Otomatis di kasir saat member dipilih.</p>
      <Input v-model.number="pctBaru" type="number" min="0" max="100" inputmode="numeric" placeholder="%" class="h-10 w-20 rounded-xl text-center text-[15px]" />
      <Button variant="secondary" class="h-10 rounded-xl text-[14px]" :disabled="pctBaru === null || pctBaru === '' || menyimpanPct" @click="simpanPct">Simpan</Button>
    </div>

    <div class="relative mt-4">
      <Search class="absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-muted-foreground" />
      <Input v-model="cari" placeholder="Cari nama atau nomor" class="h-11 rounded-xl pl-10 text-[15px]" />
    </div>

    <p v-if="galat" class="mt-5 text-[15px] text-destructive">{{ galat }}</p>
    <p v-else-if="memuat" class="mt-5 text-[15px] text-muted-foreground">Memuat…</p>
    <div v-else-if="!members.length" class="mt-8 rounded-2xl border border-dashed p-8 text-center">
      <p class="text-[17px] font-semibold">Belum ada member</p>
      <p class="mt-1 text-[15px] text-muted-foreground">Tambahkan member pertama, atau daftarkan pelanggan saat memilihnya di kasir.</p>
    </div>
    <ul v-else class="mt-4 divide-y rounded-2xl border">
      <li v-for="m in tampil" :key="m.id">
        <button type="button" class="flex min-h-[64px] w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/50" @click="buka(m)">
          <span class="min-w-0">
            <span class="block truncate text-[16px] font-semibold">{{ m.name }}</span>
            <span class="block text-[13px] text-muted-foreground">{{ m.telp || "-" }} · {{ m.visits }} kunjungan<template v-if="m.last_visit"> · terakhir {{ shortDate(m.last_visit) }}</template></span>
          </span>
          <span class="tabular shrink-0 text-[15px] font-semibold">{{ formatRp(m.spent) }}</span>
        </button>
      </li>
      <li v-if="!tampil.length" class="px-4 py-6 text-center text-[15px] text-muted-foreground">Tidak ada yang cocok.</li>
    </ul>

    <Dialog :open="bukaTambah" @update:open="bukaTambah = $event">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle class="text-xl">Tambah member</DialogTitle>
          <DialogDescription>Nomor WhatsApp dipakai untuk menghubungi member.</DialogDescription>
        </DialogHeader>
        <form class="grid gap-4" @submit.prevent="simpan">
          <div class="grid gap-2"><Label for="m-nama">Nama</Label><Input id="m-nama" v-model="nama" class="h-12 rounded-xl text-base" /></div>
          <div class="grid gap-2"><Label for="m-telp">Nomor WhatsApp</Label><Input id="m-telp" v-model="telp" type="tel" class="h-12 rounded-xl text-base" /></div>
          <p v-if="galatForm" class="text-sm text-destructive">{{ galatForm }}</p>
          <Button type="submit" class="h-12 rounded-xl text-base" :disabled="menyimpan">{{ menyimpan ? "Menyimpan…" : "Simpan member" }}</Button>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog :open="Boolean(dipilih)" @update:open="(v) => !v && (dipilih = null)">
      <DialogContent v-if="dipilih" class="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle class="text-xl">{{ dipilih.name }}</DialogTitle>
          <DialogDescription>
            <a v-if="dipilih.telp" :href="wa(dipilih.telp)" target="_blank" rel="noopener" class="text-primary underline">{{ dipilih.telp }}</a>
            <template v-else>Belum ada nomor</template>
          </DialogDescription>
        </DialogHeader>
        <div class="grid grid-cols-2 gap-3 text-center">
          <div class="rounded-2xl bg-muted/60 p-3"><p class="text-[13px] text-muted-foreground">Kunjungan</p><p class="text-[22px] font-bold">{{ dipilih.visits }}</p></div>
          <div class="rounded-2xl bg-muted/60 p-3"><p class="text-[13px] text-muted-foreground">Total belanja</p><p class="tabular whitespace-nowrap text-[19px] font-bold leading-[33px]">{{ formatRp(dipilih.spent) }}</p></div>
        </div>
        <p class="text-[15px] font-semibold">Riwayat belanja</p>
        <p v-if="memuatRiwayat" class="text-[15px] text-muted-foreground">Memuat…</p>
        <p v-else-if="!riwayat.length" class="text-[15px] text-muted-foreground">Belum ada transaksi.</p>
        <ul v-else class="divide-y rounded-2xl border">
          <li v-for="r in riwayat" :key="r.id" class="px-4 py-3">
            <div class="flex items-baseline justify-between gap-3">
              <span class="text-[13px] text-muted-foreground">{{ dateTime(r.paid_at) }}</span>
              <span class="tabular text-[15px] font-semibold">{{ formatRp(r.grand_total) }}</span>
            </div>
            <p class="mt-0.5 text-[14px]">{{ r.items }}</p>
            <p v-if="r.discount > 0" class="text-[13px] text-emerald-700">Diskon member −{{ formatRp(r.discount) }}</p>
          </li>
        </ul>
        <Button variant="secondary" class="h-11 rounded-xl text-[15px]" @click="cabutMember(dipilih)">Hapus status member</Button>
      </DialogContent>
    </Dialog>
  </div>
</template>
