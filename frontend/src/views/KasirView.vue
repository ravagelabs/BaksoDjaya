<script setup>
import { ref, computed, onMounted } from "vue";
import { useRouter } from "vue-router";
import { ArrowRight, ChevronDown, FilePenLine, Minus, Plus, Printer, Search, Trash2, UserRound, X } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import ProductCard from "@/components/ProductCard.vue";
import CustomizeDialog from "@/components/CustomizeDialog.vue";
import OrderSetupDialog from "@/components/OrderSetupDialog.vue";
import CustomerPopup from "@/components/CustomerPopup.vue";
import OrderSlipPopup from "@/components/OrderSlipPopup.vue";
import { printOrderSlip, canAutoPrint } from "@/lib/receipt";
import { api } from "@/lib/api";
import {
  formatRp,
  number,
  longDate,
  orderNo,
  KASIR_ORDER_TYPES,
  splitName,
  optionsText,
  OUTLET_BRANCH,
} from "@/lib/format";
import { useCatalogStore } from "@/stores/catalog";
import { useOrderStore } from "@/stores/order";
import { useUiStore } from "@/stores/ui";

const catalog = useCatalogStore();
const order = useOrderStore();
const ui = useUiStore();
const router = useRouter();

onMounted(() => catalog.load());

// ---- Menu: cari dan filter kategori ----
const query = ref("");
const category = ref("Semua");

const visibleProducts = computed(() => {
  const q = query.value.trim().toLowerCase();
  return catalog.gridProducts.filter((p) => {
    if (category.value !== "Semua" && (p.category || "Lainnya") !== category.value) return false;
    if (!q) return true;
    return p.name.toLowerCase().includes(q) || String(p.id) === q;
  });
});

// ---- Tambah item ----
const customizing = ref(null);
const showCustomize = ref(false);

function openCustomize(product) {
  customizing.value = product;
  showCustomize.value = true;
}

// Tombol +: langsung tambah dengan pilihan default. Paket tetap harus dipilih dulu.
function quickAdd(product) {
  if (product.isPaket) return openCustomize(product);
  order.addLine({ product, qty: 1, options: catalog.defaultOptions(product.category) });
}

function addFromDialog(item) {
  order.addLine(item);
  showCustomize.value = false;
}

// ---- Baris pesanan ----
const activeLine = ref(null);
const toggleLine = (key) => (activeLine.value = activeLine.value === key ? null : key);

function lineDetail(line) {
  const parts = [];
  const { detail } = splitName(line.name);
  if (detail) parts.push(detail);
  if (line.options?.length) parts.push(optionsText(line.options));
  return parts.join(" · ");
}

// ---- Catatan pesanan ----
const editingNote = ref(false);

// ---- Meja, tipe, pelanggan ----
const showSetup = ref(false);
const showCustomer = ref(false);
const customers = ref([]);
const customersLoading = ref(false);
const customerSaving = ref(false);
const customerError = ref("");

async function openCustomer() {
  customerError.value = "";
  showCustomer.value = true;
  customersLoading.value = true;
  try {
    customers.value = (await api("/customers")).data;
  } catch (e) {
    customerError.value = e.message;
  } finally {
    customersLoading.value = false;
  }
}

async function saveCustomer({ name, telp, type, isMember }) {
  customerSaving.value = true;
  customerError.value = "";
  try {
    const json = await api("/customers", { method: "POST", body: { name, telp, type, isMember } });
    order.setCustomer(json.data ?? { name, telp, type, is_member: Boolean(isMember) });
    showCustomer.value = false;
  } catch (e) {
    customerError.value = e.message;
  } finally {
    customerSaving.value = false;
  }
}

function selectCustomer(c) {
  order.setCustomer(c);
  showCustomer.value = false;
}

// HP: panel pesanan jadi lembar dari bawah, dibuka lewat bar ringkasan
const lembarTerbuka = ref(false);

// ---- Aksi ----
const title = computed(() => (order.billId ? `Pesanan ${orderNo(order.billId)}` : "Pesanan baru"));
const inKitchen = computed(() => Boolean(order.kitchenStatus));
const isDineIn = computed(() => order.orderType === "dine_in");

// Alur 1, dine-in:   pilih menu -> pilih meja -> kirim ke dapur -> bayar
// Alur 2, take away: pilih menu -> bayar -> otomatis masuk dapur
const primaryAction = computed(() => {
  if (!isDineIn.value || inKitchen.value) return { label: "Bayar", run: goPay };
  if (!order.table) return { label: "Pilih meja", run: () => (showSetup.value = true) };
  return { label: "Kirim ke dapur", run: sendToKitchen };
});

const flowHint = computed(() => {
  if (!isDineIn.value) return "Take away dibayar dulu, lalu otomatis masuk antrean dapur.";
  if (inKitchen.value) return "Sudah di dapur. Bayar setelah pelanggan selesai.";
  if (!order.table) return "Pilih meja, lalu kirim ke dapur.";
  return "Kirim ke dapur sekarang, bayar setelah pelanggan selesai.";
});

function chooseType(type) {
  if (type === order.orderType) return;
  order.setOrderType(type);
  if (type === "dine_in" && !order.table) showSetup.value = true;
}

async function sendToKitchen() {
  if (isDineIn.value && !order.table) {
    showSetup.value = true;
    return;
  }
  const updated = inKitchen.value;
  try {
    const id = await order.save(ui.user.id, { sendToKitchen: true });
    // Nota pesanan dibuat dari isi kasir supaya bisa langsung dicetak (masih dalam ketukan yang sama)
    const slip = order.snapshot(id);
    if (canAutoPrint()) printOrderSlip(slip, { updated });
    openSlip(slip, updated, updated ? `Pesanan ${orderNo(id)} diperbarui` : `Pesanan ${orderNo(id)} dikirim ke dapur`);
    order.reset();
  } catch (e) {
    ui.toast(e.message, "error");
  }
}

// ---- Nota pesanan (ditaruh di meja) ----
const showSlip = ref(false);
const slipBill = ref(null);
const slipUpdated = ref(false);
const slipTitle = ref("Nota pesanan");

function openSlip(bill, updated = false, title = "Nota pesanan") {
  slipBill.value = bill;
  slipUpdated.value = updated;
  slipTitle.value = title;
  showSlip.value = true;
}

function reprintSlip() {
  openSlip(order.snapshot(order.billId), false, `Nota pesanan ${orderNo(order.billId)}`);
}

async function saveOrder() {
  try {
    const id = await order.save(ui.user.id);
    ui.toast(`Pesanan ${orderNo(id)} disimpan sebagai draft`);
    order.reset();
  } catch (e) {
    ui.toast(e.message, "error");
  }
}

function goPay() {
  router.push("/transaksi/bayar");
}
</script>

<template>
  <div class="relative flex h-full">
    <!-- Kiri: menu -->
    <section class="flex min-w-0 flex-1 flex-col pb-20 md:pb-0">
      <div class="px-4 pt-4 md:px-6 md:pt-6">
        <div class="flex min-w-0 items-center gap-3 md:gap-4">
          <h1 class="text-[22px] font-bold leading-none tracking-tight md:text-[30px]">Menu</h1>
          <span
            class="flex h-9 min-w-0 items-center justify-between gap-3 truncate rounded-full border bg-card px-3 text-[13px] text-muted-foreground sm:min-w-48 md:h-10 md:text-[14px]"
            :title="longDate()"
          >
            {{ OUTLET_BRANCH }}
            <ChevronDown class="size-4 text-muted-foreground" />
          </span>
        </div>

        <label class="relative mt-3 block md:mt-5">
          <span class="sr-only">Cari menu</span>
          <Search class="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-muted-foreground" />
          <input
            v-model="query"
            type="search"
            placeholder="Cari menu atau kode produk"
            class="h-11 w-full rounded-xl bg-muted pr-4 pl-10 text-[16px] outline-none md:h-12 placeholder:text-muted-foreground focus:ring-3 focus:ring-ring/20"
          />
        </label>

        <div class="-mx-4 mt-2 flex gap-1 overflow-x-auto px-2 [scrollbar-width:none] md:mx-0 md:mt-3 md:px-0" role="tablist" aria-label="Kategori">
          <button
            v-for="c in ['Semua', ...catalog.categories]"
            :key="c"
            type="button"
            role="tab"
            :aria-selected="category === c"
            class="relative h-10 shrink-0 px-2.5 text-[14px] transition-colors md:h-11 md:px-3 md:text-[15px]"
            :class="category === c ? 'font-semibold text-primary' : 'text-foreground/75 hover:text-foreground'"
            @click="category = c"
          >
            {{ c }}
            <span v-if="category === c" class="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-primary" />
          </button>
        </div>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-6 md:px-6 md:pt-4">
        <p v-if="catalog.loading" class="text-[15px] text-muted-foreground">Memuat menu...</p>
        <div v-else-if="catalog.error" class="flex items-center gap-3 text-[15px] text-destructive">
          {{ catalog.error }}
          <Button variant="secondary" size="sm" @click="catalog.load(true)">Coba lagi</Button>
        </div>
        <p v-else-if="!visibleProducts.length" class="text-[15px] text-muted-foreground">Menu tidak ditemukan.</p>
        <div v-else data-tour="menu" class="grid grid-cols-2 gap-x-3 gap-y-5 md:grid-cols-[repeat(auto-fill,minmax(240px,1fr))] md:gap-x-5 md:gap-y-7">
          <ProductCard
            v-for="p in visibleProducts"
            :key="p.id"
            :product="p"
            @open="openCustomize"
            @quick-add="quickAdd"
          />
        </div>
      </div>
    </section>

    <!-- Kanan: pesanan -->
    <!-- HP: bar ringkasan pesanan di bawah layar -->
    <button
      v-if="!lembarTerbuka"
      data-tour="ringkasan"
      type="button"
      class="absolute inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-20 flex h-14 items-center justify-between gap-3 rounded-2xl bg-primary px-5 text-primary-foreground shadow-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/40 md:hidden"
      @click="lembarTerbuka = true"
    >
      <span class="text-[15px] font-semibold">{{ order.isEmpty ? title : `${number.format(order.itemCount)} item · ${title}` }}</span>
      <span class="flex items-center gap-2 text-[16px] font-bold tabular-nums">{{ formatRp(order.total) }} <ChevronDown class="size-5 rotate-180" /></span>
    </button>
    <div v-if="lembarTerbuka" class="absolute inset-0 z-30 bg-black/40 md:hidden" aria-hidden="true" @click="lembarTerbuka = false" />

    <aside
      class="flex flex-col bg-card max-md:absolute max-md:inset-x-0 max-md:bottom-0 max-md:z-40 max-md:max-h-[88%] max-md:rounded-t-3xl max-md:pb-[env(safe-area-inset-bottom)] max-md:shadow-2xl max-md:transition-[translate,visibility] max-md:duration-300 md:w-[360px] md:shrink-0 md:border-l xl:w-[400px]"
      :class="lembarTerbuka ? '' : 'max-md:invisible max-md:translate-y-[130%]'"
    >
      <button
        type="button"
        class="mx-auto mt-2 flex h-6 w-16 items-center justify-center md:hidden"
        aria-label="Tutup pesanan"
        @click="lembarTerbuka = false"
      >
        <span class="h-1.5 w-10 rounded-full bg-muted-foreground/30" />
      </button>
      <div class="px-4 pt-4 md:px-6 md:pt-5">
        <div class="flex items-start justify-between gap-3">
          <h2 class="text-[22px] font-bold leading-tight tracking-tight md:text-[28px]">{{ title }}</h2>
          <div class="flex shrink-0 items-center">
            <button
              v-if="inKitchen"
              type="button"
              class="flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              @click="reprintSlip"
            >
              <Printer class="size-4" /> Nota
            </button>
            <button
              v-if="!order.isEmpty || order.billId"
              type="button"
              class="flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              @click="order.reset()"
            >
              <X class="size-4" /> {{ order.billId ? "Tutup" : "Kosongkan" }}
            </button>
          </div>
        </div>

        <div data-tour="tipe" class="mt-3 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="radiogroup" aria-label="Tipe pesanan">
          <button
            v-for="t in KASIR_ORDER_TYPES"
            :key="t.value"
            type="button"
            role="radio"
            :aria-checked="order.orderType === t.value"
            class="h-11 rounded-lg text-[15px] transition-colors"
            :class="order.orderType === t.value ? 'bg-card font-semibold text-primary shadow-xs' : 'text-muted-foreground hover:text-foreground'"
            @click="chooseType(t.value)"
          >
            {{ t.label }}
          </button>
        </div>

        <div class="mt-3 grid gap-2.5" :class="isDineIn ? 'grid-cols-2' : 'grid-cols-1'">
          <button
            v-if="isDineIn"
            type="button"
            class="flex h-12 items-center justify-between gap-2 rounded-xl border bg-card px-4 text-[16px] hover:bg-muted/60"
            :class="order.table ? 'font-semibold' : 'text-primary'"
            @click="showSetup = true"
          >
            <span class="truncate">{{ order.table ? `Meja ${order.table.code}${order.guests ? ` · ${order.guests}` : ""}` : "Pilih meja" }}</span>
            <ChevronDown class="size-4 shrink-0 text-muted-foreground" />
          </button>
          <button
            type="button"
            class="flex h-12 items-center justify-between gap-2 rounded-xl border bg-card px-4 text-[16px] hover:bg-muted/60"
            :class="order.customer ? 'font-semibold' : 'text-muted-foreground'"
            @click="openCustomer"
          >
            <span class="flex min-w-0 items-center gap-2"><UserRound class="size-[18px] shrink-0" /><span class="truncate">{{ order.customer ? order.customer.name : "Pelanggan" }}</span></span>
            <ChevronDown class="size-4 shrink-0 text-muted-foreground" />
          </button>
        </div>
        <p class="mt-2.5 text-sm text-muted-foreground">{{ flowHint }}</p>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 md:px-6">
        <div v-if="order.isEmpty" class="flex h-full flex-col items-center justify-center pb-10 text-center">
          <p class="text-[17px] font-semibold">Belum ada item</p>
          <p class="mt-1 text-[15px] text-muted-foreground">Ketuk menu di kiri untuk mulai.</p>
        </div>

        <ul v-else class="flex flex-col">
          <li v-for="line in order.lines" :key="line.key" class="border-b last:border-b-0">
            <button
              type="button"
              class="flex w-full items-start gap-4 py-4 text-left"
              :aria-expanded="activeLine === line.key"
              @click="toggleLine(line.key)"
            >
              <span class="min-w-0 flex-1">
                <span class="block text-[15px] font-semibold leading-snug md:text-[16px]">{{ splitName(line.name).title }}</span>
                <span v-if="lineDetail(line)" class="mt-0.5 block text-[15px] text-muted-foreground">{{ lineDetail(line) }}</span>
                <span v-if="line.note" class="mt-0.5 block text-[15px] text-muted-foreground">{{ line.note }}</span>
              </span>
              <span class="tabular flex h-9 min-w-11 shrink-0 items-center justify-center rounded-lg border px-2 text-[16px]">{{ line.qty }}</span>
              <span class="tabular w-24 shrink-0 pt-1.5 text-right text-[15px] md:text-[16px]">{{ formatRp(line.price * line.qty) }}</span>
            </button>
            <div v-if="activeLine === line.key" class="flex items-center gap-3 pb-4">
              <div class="flex h-11 items-center rounded-xl bg-muted px-1">
                <button type="button" class="flex size-9 items-center justify-center rounded-lg hover:bg-card" aria-label="Kurangi" @click="order.changeQty(line.key, -1)">
                  <Minus class="size-4" />
                </button>
                <span class="tabular w-8 text-center font-semibold">{{ line.qty }}</span>
                <button type="button" class="flex size-9 items-center justify-center rounded-lg hover:bg-card" aria-label="Tambah" @click="order.changeQty(line.key, 1)">
                  <Plus class="size-4" />
                </button>
              </div>
              <button
                type="button"
                class="flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-medium text-destructive hover:bg-destructive/10"
                @click="order.removeLine(line.key)"
              >
                <Trash2 class="size-4" /> Hapus
              </button>
            </div>
          </li>
        </ul>

        <div v-if="!order.isEmpty" class="border-t py-4">
          <textarea
            v-if="editingNote || order.note"
            :value="order.note"
            rows="2"
            maxlength="200"
            placeholder="Catatan untuk seluruh pesanan"
            class="w-full resize-none rounded-xl border bg-muted/30 px-4 py-3 text-[15px] outline-none focus:border-primary focus:ring-3 focus:ring-ring/20"
            @input="order.setNote($event.target.value)"
          />
          <button
            v-else
            type="button"
            class="text-[17px] font-medium text-primary hover:underline"
            @click="editingNote = true"
          >
            + Tambah catatan pesanan
          </button>
        </div>
      </div>

      <div class="border-t px-4 pt-3 pb-4 md:px-6 md:pt-4 md:pb-5">
        <dl class="tabular grid grid-cols-[1fr_auto] gap-y-1.5 text-[15px]">
          <dt class="text-muted-foreground">Subtotal</dt>
          <dd class="text-right">{{ formatRp(order.subtotal) }}</dd>
          <template v-if="order.discount > 0">
            <dt class="text-muted-foreground">Diskon member ({{ order.memberPct }}%)</dt>
            <dd class="text-right text-emerald-700">−{{ formatRp(order.discount) }}</dd>
          </template>
          <dt class="text-muted-foreground">Pajak / biaya</dt>
          <dd class="text-right">{{ formatRp(order.tax) }}</dd>
          <dt class="mt-2 self-end text-xl font-semibold">Total</dt>
          <dd class="mt-2 text-right text-[28px] font-bold leading-none tracking-tight md:text-[34px]">{{ formatRp(order.total) }}</dd>
        </dl>

        <!-- Kiri: aksi sekunder, kanan: aksi utama (satu baris supaya daftar pesanan lebih panjang) -->
        <div data-tour="aksi" class="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-2.5">
          <Button
            v-if="inKitchen"
            variant="secondary"
            class="h-13 rounded-xl px-3 text-[15px] font-semibold"
            :disabled="order.isEmpty || order.saving || !order.dirty"
            @click="sendToKitchen"
          >
            Perbarui
          </Button>
          <!-- Simpan sebagai draft jarang dipakai, cukup tombol ikon -->
          <Button
            v-else
            variant="secondary"
            class="size-13 rounded-xl p-0"
            title="Simpan sebagai draft"
            aria-label="Simpan sebagai draft"
            :disabled="order.isEmpty || order.saving"
            @click="saveOrder"
          >
            <FilePenLine class="size-5" />
          </Button>
          <Button
            class="h-13 justify-between rounded-xl px-4 text-base font-semibold"
            :disabled="order.isEmpty || order.saving"
            @click="primaryAction.run"
          >
            {{ order.saving ? "Memproses..." : primaryAction.label }}
            <ArrowRight class="size-5" />
          </Button>
        </div>
      </div>
    </aside>

    <CustomizeDialog v-model:open="showCustomize" :product="customizing" @add="addFromDialog" />
    <OrderSetupDialog v-model:open="showSetup" />
    <OrderSlipPopup
      v-model:open="showSlip"
      :bill="slipBill"
      :title="slipTitle"
      :updated="slipUpdated"
      @print="printOrderSlip(slipBill, { updated: slipUpdated })"
    />
    <CustomerPopup
      v-model:open="showCustomer"
      :customers="customers"
      :member-aktif="ui.memberAktif"
      :loading="customersLoading"
      :saving="customerSaving"
      :error="customerError"
      @save-customer="saveCustomer"
      @select-customer="selectCustomer"
    />
  </div>
</template>
