<script setup>
import { ref, computed, onMounted, onUnmounted } from "vue";
import { Volume2, VolumeX } from "@lucide/vue";
import { useLive, unlockSound, soundReady, chime } from "@/lib/live";
import { api } from "@/lib/api";
import { minutesSince, orderNo, orderTypeLabel, splitName, optionsText } from "@/lib/format";
import { useUiStore } from "@/stores/ui";

const ui = useUiStore();

const bills = ref([]);
const loading = ref(true);
const online = ref(true);
const now = ref(Date.now());
const busy = ref(null); // id bill yang sedang diperbarui
const fresh = ref(new Set()); // pesanan yang baru masuk, disorot beberapa detik
const soundOn = ref(false);

// Ketukan pertama di halaman mengaktifkan suara (aturan browser, terutama Safari iPad)
function enableSound() {
  unlockSound();
  setTimeout(() => (soundOn.value = soundReady()), 50);
}

function highlight(id) {
  fresh.value = new Set(fresh.value).add(id);
  setTimeout(() => {
    const next = new Set(fresh.value);
    next.delete(id);
    fresh.value = next;
  }, 6000);
}

// Update realtime dari backend: pesanan baru langsung muncul tanpa menunggu polling
const { connected } = useLive(async (type, data) => {
  await load();
  if (type === "kitchen:new") {
    if (data.billId) highlight(data.billId);
    if (soundOn.value) chime();
    const b = bills.value.find((x) => x.billId === data.billId);
    ui.toast(b ? `Pesanan baru: ${label(b)}` : "Pesanan baru masuk");
  }
});

// Di HP satu kolom tampil sekaligus, dipilih lewat segmen; di layar lebar ketiganya berdampingan
const kolom = ref("new");
const COLUMNS = [
  { key: "new", title: "Baru", action: "Mulai masak", next: "cooking", time: "text-primary", primary: true },
  { key: "cooking", title: "Dimasak", action: "Tandai siap", next: "ready", time: "text-[#8a5a12]", primary: true },
  { key: "ready", title: "Siap saji", action: "Sudah disajikan", next: "served", time: "text-success", primary: false },
];

async function load() {
  try {
    bills.value = (await api("/bills/kitchen")).data;
    online.value = true;
  } catch {
    online.value = false;
  } finally {
    loading.value = false;
  }
}

let timer;
onMounted(() => {
  load();
  timer = setInterval(() => {
    now.value = Date.now();
    load();
  }, 10000);
});
onUnmounted(() => clearInterval(timer));

const byStatus = computed(() => {
  const groups = { new: [], cooking: [], ready: [] };
  for (const b of bills.value) groups[b.kitchen_status]?.push(b);
  return groups;
});

const label = (b) => (b.table_code ? `Meja ${b.table_code}` : `${orderTypeLabel(b.order_type)} ${orderNo(b.billId)}`);

// Catatan pelanggan: catatan pesanan + catatan per item
function notes(b) {
  const list = [];
  if (b.note) list.push(b.note);
  for (const i of b.billItems) if (i.note) list.push(`${splitName(i.name).title}: ${i.note}`);
  return list;
}

function itemDetail(i) {
  return [splitName(i.name).detail, optionsText(i.options)].filter(Boolean).join(" · ");
}

async function advance(b, next) {
  busy.value = b.billId;
  try {
    await api(`/bills/${b.billId}/kitchen`, { method: "PATCH", body: { kitchenStatus: next } });
    b.kitchen_status = next; // langsung pindah kolom, sinkron lagi di polling berikutnya
    if (next === "served") bills.value = bills.value.filter((x) => x.billId !== b.billId);
  } catch (e) {
    ui.toast(e.message, "error");
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div class="h-full overflow-y-auto overscroll-contain px-4 py-5 md:px-8 md:py-7">
    <div class="flex items-center gap-2.5">
      <h1 class="min-w-0 flex-1 truncate text-[22px] font-bold leading-tight tracking-tight md:text-[28px]">Antrean dapur</h1>
      <span
        class="flex shrink-0 items-center gap-1.5 text-[13px] font-medium"
        :class="connected && online ? 'text-success' : 'text-warning'"
        role="status"
      >
        <span class="size-2 rounded-full" :class="connected && online ? 'animate-pulse bg-success' : 'bg-warning'" />
        {{ connected && online ? "Tersambung" : online ? "Menyambung…" : "Luring" }}
      </span>
      <button
        type="button"
        class="flex size-9 shrink-0 items-center justify-center rounded-full border transition-colors md:size-10"
        :class="soundOn ? 'border-primary/30 bg-secondary text-primary' : 'bg-card text-muted-foreground hover:text-foreground'"
        :aria-pressed="soundOn"
        :aria-label="soundOn ? 'Matikan suara' : 'Aktifkan suara'"
        :title="soundOn ? 'Suara aktif' : 'Aktifkan suara'"
        @click="soundOn ? (soundOn = false) : enableSound()"
      >
        <Volume2 v-if="soundOn" class="size-[18px]" />
        <VolumeX v-else class="size-[18px]" />
      </button>
    </div>
    <p class="mt-1 text-[13px] text-muted-foreground md:text-[14px]">
      {{ bills.length }} pesanan aktif · urut sesuai waktu masuk
    </p>

    <div class="mt-4 grid grid-cols-3 rounded-xl bg-muted p-[3px] lg:hidden" role="tablist" aria-label="Status pesanan">
      <button
        v-for="col in COLUMNS"
        :key="col.key"
        type="button"
        role="tab"
        class="h-9 rounded-[9px] text-[13px] transition"
        :class="kolom === col.key ? 'bg-card font-semibold text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-muted-foreground'"
        :aria-selected="kolom === col.key"
        @click="kolom = col.key"
      >
        {{ col.title }} · <span class="tabular">{{ byStatus[col.key].length }}</span>
      </button>
    </div>

    <p v-if="loading" class="mt-6 text-[15px] text-muted-foreground">Memuat antrean...</p>
    <div v-else class="mt-4 grid gap-6 md:mt-6 lg:grid-cols-3">
      <section v-for="col in COLUMNS" :key="col.key" :class="kolom === col.key ? '' : 'hidden lg:block'">
        <div class="hidden items-center justify-between lg:flex">
          <h2 class="text-[19px] font-semibold">{{ col.title }}</h2>
          <span class="rounded-full bg-secondary px-3 py-1 text-[13px] font-semibold text-primary tabular">
            {{ byStatus[col.key].length }} pesanan
          </span>
        </div>

        <p v-if="!byStatus[col.key].length" class="flex h-[72px] items-center justify-center rounded-2xl border border-dashed text-[14px] text-muted-foreground lg:mt-4">
          Kosong
        </p>

        <article
          v-for="b in byStatus[col.key]"
          :key="b.billId"
          class="mb-3 rounded-2xl border bg-card p-4 transition-shadow duration-500 lg:mt-4 lg:mb-0 lg:p-5"
          :class="fresh.has(b.billId) ? 'border-primary shadow-[0_0_0_4px_rgba(101,54,181,0.18)]' : ''"
        >
          <header class="flex items-baseline justify-between gap-2">
            <h3 class="flex min-w-0 items-center gap-2 text-[17px] font-semibold md:text-[19px]">
              <span class="truncate">{{ label(b) }}</span>
              <span v-if="fresh.has(b.billId)" class="shrink-0 rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground">Baru</span>
            </h3>
            <span class="tabular shrink-0 text-[13px] font-medium" :class="col.time">{{ minutesSince(b.sent_to_kitchen_at, now) }} menit</span>
          </header>

          <ul class="mt-2.5 flex flex-col gap-1.5">
            <li v-for="i in b.billItems" :key="i.id">
              <p class="text-[15px] md:text-[16px]" :class="i === b.billItems[0] ? 'font-semibold' : ''">
                <span class="tabular mr-1.5">{{ i.qty }}×</span>{{ splitName(i.name).title }}
              </p>
              <p v-if="itemDetail(i)" class="ml-6 text-[13px] text-muted-foreground">{{ itemDetail(i) }}</p>
            </li>
          </ul>

          <p
            v-for="(n, idx) in notes(b)"
            :key="idx"
            class="mt-2.5 rounded-xl bg-warning-soft px-3 py-2 text-[14px] font-semibold text-warning"
          >
            Catatan: {{ n }}
          </p>

          <button
            type="button"
            class="mt-3 h-11 w-full rounded-xl text-[15px] font-semibold transition-colors disabled:opacity-60"
            :class="col.primary ? 'bg-primary text-primary-foreground hover:bg-primary-hover' : 'bg-muted text-foreground hover:bg-[#e9e9ec]'"
            :disabled="busy === b.billId"
            @click="advance(b, col.next)"
          >
            {{ busy === b.billId ? "Menyimpan..." : col.action }}
          </button>
        </article>
      </section>
    </div>
  </div>
</template>
