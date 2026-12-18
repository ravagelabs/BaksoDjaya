<script setup>
import { ref, computed, onMounted, onUnmounted } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/lib/api";
import { formatRp, minutesSince } from "@/lib/format";
import { useOrderStore } from "@/stores/order";
import { useUiStore } from "@/stores/ui";
import { useSafeLoad } from "@/composables/useSafeLoad";
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import { useLive } from "@/lib/live";
import { QrCode } from "@lucide/vue";

const order = useOrderStore();
const ui = useUiStore();
const router = useRouter();
const { confirmOpen, guard, proceed } = useSafeLoad();

const tables = ref([]);
const loading = ref(true);
const error = ref("");
const now = ref(Date.now());
const filter = ref(null); // null | available | occupied | waiting_payment

const STATUS = {
  available: { label: "Tersedia", card: "bg-card", text: "text-success", chip: "bg-muted text-foreground" },
  occupied: { label: "Terisi", card: "bg-secondary", text: "text-primary", chip: "bg-secondary text-primary" },
  waiting_payment: { label: "Menunggu bayar", card: "bg-warning-soft", text: "text-warning", chip: "bg-warning-soft text-warning" },
};

async function load() {
  try {
    tables.value = (await api("/tables")).data;
    error.value = "";
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

// Status meja ikut berubah begitu ada pesanan dikirim, disajikan, atau dibayar
useLive(() => load());

let timer;
onMounted(() => {
  load();
  timer = setInterval(() => {
    now.value = Date.now();
    load();
  }, 15000);
});
onUnmounted(() => clearInterval(timer));

const counts = computed(() => {
  const c = { available: 0, occupied: 0, waiting_payment: 0 };
  for (const t of tables.value) c[t.status]++;
  return c;
});

const visible = computed(() => (filter.value ? tables.value.filter((t) => t.status === filter.value) : tables.value));

function subline(t) {
  if (t.status === "available") return "";
  if (t.status === "waiting_payment") return formatRp(t.grand_total);
  const parts = [];
  if (t.guests) parts.push(`${t.guests} tamu`);
  parts.push(`${minutesSince(t.bill_created_at, now.value)} menit`);
  return parts.join(" · ");
}

function open(t) {
  guard(async () => {
    try {
      if (t.status === "available") {
        order.reset();
        order.setTable(t);
        order.dirty = false;
        router.push("/kasir");
        return;
      }
      await order.fetchAndLoad(t.bill_id);
      router.push(t.status === "waiting_payment" ? "/transaksi/bayar" : "/kasir");
    } catch (e) {
      ui.toast(e.message, "error");
    }
  });
}
</script>

<template>
  <div class="h-full overflow-y-auto overscroll-contain px-4 py-5 md:px-8 md:py-7">
    <div class="flex items-center justify-between gap-3">
      <h1 class="text-[22px] font-bold leading-tight tracking-tight md:text-[28px]">Ruang makan</h1>
      <RouterLink
        to="/meja/qr"
        class="flex h-9 shrink-0 items-center gap-1.5 rounded-full border bg-card px-3 text-[13px] font-semibold text-primary hover:bg-muted/60 md:h-10 md:px-4 md:text-[14px]"
      >
        <QrCode class="size-4" /> QR meja
      </RouterLink>
    </div>
    <p class="mt-1 text-[13px] text-muted-foreground md:text-[14px]">
      {{ tables.length }} meja · {{ counts.occupied }} terisi · {{ counts.waiting_payment }} menunggu bayar
    </p>

    <div class="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:px-0" role="group" aria-label="Filter status meja">
      <button
        type="button"
        class="h-9 shrink-0 rounded-full px-3.5 text-[13px] font-semibold transition"
        :class="filter === null ? 'bg-foreground text-background' : 'bg-muted text-foreground'"
        :aria-pressed="filter === null"
        @click="filter = null"
      >
        Semua <span class="tabular opacity-70">{{ tables.length }}</span>
      </button>
      <button
        v-for="key in ['occupied', 'waiting_payment']"
        :key="key"
        type="button"
        class="h-9 shrink-0 rounded-full px-3.5 text-[13px] font-medium transition"
        :class="filter === key ? 'bg-foreground text-background' : STATUS[key].chip"
        :aria-pressed="filter === key"
        @click="filter = filter === key ? null : key"
      >
        {{ STATUS[key].label }} <span class="tabular opacity-70">{{ counts[key] }}</span>
      </button>
    </div>

    <p v-if="loading" class="mt-6 text-[15px] text-muted-foreground">Memuat meja...</p>
    <p v-else-if="error" class="mt-6 text-[15px] text-destructive">{{ error }}</p>
    <div v-else class="mt-4 grid grid-cols-2 gap-2.5 md:mt-6 md:gap-4 lg:grid-cols-3 xl:grid-cols-4">
      <button
        v-for="t in visible"
        :key="t.id"
        type="button"
        class="flex min-h-[92px] flex-col rounded-2xl border border-black/5 p-3.5 text-left transition hover:brightness-[0.98] focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none md:min-h-32 md:p-5"
        :class="STATUS[t.status].card"
        @click="open(t)"
      >
        <span class="flex items-baseline justify-between gap-2">
          <span class="tabular text-[28px] font-semibold leading-none tracking-tight md:text-[36px]">{{ t.code }}</span>
          <span class="shrink-0 text-[13px] text-muted-foreground">{{ t.seats }} kursi</span>
        </span>
        <span class="mt-auto pt-2 text-[15px] font-semibold md:text-[17px]" :class="STATUS[t.status].text">{{ STATUS[t.status].label }}</span>
        <span v-if="subline(t)" class="tabular text-[13px] text-muted-foreground md:text-[14px]">{{ subline(t) }}</span>
      </button>
    </div>

    <ConfirmDialog
      v-model:open="confirmOpen"
      title="Ganti pesanan di kasir?"
      description="Pesanan yang sedang dibuat belum disimpan dan akan dibuang."
      confirm-label="Buang & lanjutkan"
      @confirm="proceed"
    />
  </div>
</template>
