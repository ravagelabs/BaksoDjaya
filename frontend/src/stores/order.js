import { defineStore } from "pinia";
import { ref, computed } from "vue";
import { api } from "@/lib/api";
import { lineTotal } from "@/lib/format";

// Kunci baris keranjang: produk + opsi + catatan. Item sama dengan opsi berbeda jadi baris terpisah.
const lineKey = (productId, options, note) =>
  `${productId}|${JSON.stringify((options ?? []).map((o) => [o.group, o.name]))}|${note ?? ""}`;

// Pesanan yang sedang dibuat di kasir. Disimpan di store supaya tetap ada saat pindah tab.
export const useOrderStore = defineStore("order", () => {
  const billId = ref(null);
  const lines = ref([]); // { key, product_id, name, category, price, qty, note, options }
  const customer = ref(null);
  const table = ref(null); // { id, code }
  // null = belum dipilih; kasir wajib memilih Dine-in / Take away sebelum bayar
  const orderType = ref(null);
  const guests = ref(null);
  const note = ref("");
  const kitchenStatus = ref(null);
  const dirty = ref(false);
  const saving = ref(false);
  // Kunci unik pesanan ini. Tetap sama saat kirim ulang, supaya server tidak membuat nota kedua.
  let clientKey = null;
  const newKey = () =>
    crypto.randomUUID?.() ??
    "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
      (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16)
    );

  const subtotal = computed(() => lines.value.reduce((sum, l) => sum + lineTotal(l), 0));
  // Total potongan dari diskon per item (untuk ditampilkan)
  const discountTotal = computed(() => lines.value.reduce((sum, l) => sum + (l.price * l.qty - lineTotal(l)), 0));
  const tax = computed(() => 0); // Pajak / biaya mengikuti pengaturan outlet; belum ada pengaturannya
  const total = computed(() => subtotal.value + tax.value);
  const itemCount = computed(() => lines.value.reduce((sum, l) => sum + l.qty, 0));
  const isEmpty = computed(() => lines.value.length === 0);

  function touch() {
    if (!lines.value.length) clientKey = null; // kasir dikosongkan = pesanan baru
    dirty.value = true;
  }

  function addLine({ product, qty = 1, options = [], note: itemNote = "" }) {
    const extras = options.reduce((s, o) => s + (o.price || 0), 0);
    const cleanNote = itemNote.trim() || null;
    const key = lineKey(product.id, options, cleanNote);
    const existing = lines.value.find((l) => l.key === key);
    if (existing) existing.qty += qty;
    else
      lines.value.push({
        key,
        product_id: product.id,
        name: product.name,
        category: product.category,
        price: product.price + extras,
        qty,
        note: cleanNote,
        options,
        discount_pct: 0,
      });
    touch();
  }

  // Diskon per item 0-100% (100 = gratis). Baris dengan diskon berbeda tidak digabung.
  function setDiscount(key, pct) {
    const line = lines.value.find((l) => l.key === key);
    if (!line) return;
    const d = Math.min(100, Math.max(0, Math.round(Number(pct) || 0)));
    const base = line.key.replace(/\|d\d+$/, "");
    const newKey = d ? `${base}|d${d}` : base;
    const twin = lines.value.find((l) => l.key === newKey && l !== line);
    if (twin) {
      twin.qty += line.qty;
      lines.value = lines.value.filter((l) => l !== line);
    } else {
      line.discount_pct = d;
      line.key = newKey;
    }
    touch();
    return newKey;
  }

  function changeQty(key, delta) {
    const line = lines.value.find((l) => l.key === key);
    if (!line) return;
    line.qty += delta;
    if (line.qty <= 0) lines.value = lines.value.filter((l) => l.key !== key);
    touch();
  }

  function replaceLine(oldKey, { product, qty = 1, options = [], note: itemNote = "" }) {
    const index = lines.value.findIndex((l) => l.key === oldKey);
    if (index === -1) return addLine({ product, qty, options, note: itemNote });
    const extras = options.reduce((s, o) => s + (o.price || 0), 0);
    const cleanNote = itemNote.trim() || null;
    const d = lines.value[index].discount_pct || 0; // diskon baris lama tetap dipakai
    const key = lineKey(product.id, options, cleanNote) + (d ? `|d${d}` : "");
    const twin = lines.value.find((l) => l.key === key && l.key !== oldKey);
    if (twin) {
      twin.qty += qty;
      lines.value.splice(index, 1);
    } else {
      lines.value.splice(index, 1, {
        key,
        product_id: product.id,
        name: product.name,
        category: product.category,
        price: product.price + extras,
        qty,
        note: cleanNote,
        options,
        discount_pct: d,
      });
    }
    touch();
    return key;
  }

  function removeLine(key) {
    lines.value = lines.value.filter((l) => l.key !== key);
    touch();
  }

  function setTable(t) {
    table.value = t ? { id: t.id, code: t.code } : null;
    if (t) orderType.value = "dine_in";
    touch();
  }

  function setOrderType(type) {
    orderType.value = type;
    if (type !== "dine_in") table.value = null;
    touch();
  }

  function setCustomer(c) {
    customer.value = c;
    touch();
  }

  function setNote(text) {
    note.value = text;
    touch();
  }

  function setGuests(n) {
    guests.value = n;
    touch();
  }

  function reset() {
    clientKey = null;
    billId.value = null;
    lines.value = [];
    customer.value = null;
    table.value = null;
    orderType.value = null;
    guests.value = null;
    note.value = "";
    kitchenStatus.value = null;
    dirty.value = false;
  }

  // Memuat bill dari server (GET /bills/:id atau daftar bill) ke kasir
  function loadBill(bill) {
    reset();
    billId.value = bill.billId;
    // Item dengan produk + opsi + catatan yang sama digabung, supaya kunci baris tetap unik
    const merged = new Map();
    for (const i of bill.billItems) {
      const options = Array.isArray(i.options) ? i.options : [];
      const d = Number(i.discount_pct) || 0;
      const key = lineKey(i.product_id, options, i.note) + (d ? `|d${d}` : "");
      const existing = merged.get(key);
      if (existing) existing.qty += i.qty;
      else
        merged.set(key, {
          key,
          product_id: i.product_id,
          name: i.name,
          price: Number(i.price) || 0,
          qty: i.qty,
          note: i.note,
          options,
          discount_pct: d,
        });
    }
    lines.value = [...merged.values()];
    customer.value = bill.customer_id
      ? { id: bill.customer_id, name: bill.customer_name, type: bill.customer_type }
      : null;
    table.value = bill.table_id ? { id: bill.table_id, code: bill.table_code } : null;
    orderType.value = bill.order_type ?? "dine_in";
    guests.value = bill.guests ?? null;
    note.value = bill.note ?? "";
    kitchenStatus.value = bill.kitchen_status ?? null;
    dirty.value = false;
  }

  async function fetchAndLoad(id) {
    const json = await api(`/bills/${id}`);
    loadBill(json.data);
    return json.data;
  }

  function payload(employeeId, extra = {}) {
    return {
      ...(billId.value ? { billId: billId.value } : { clientKey: (clientKey ??= newKey()) }),
      customerId: customer.value?.id ?? null,
      employeeId,
      grandTotal: total.value,
      tableId: table.value?.id ?? null,
      orderType: orderType.value ?? "dine_in",
      guests: guests.value,
      note: note.value,
      billItems: lines.value.map(({ product_id, price, qty, note: n, options, discount_pct }) => ({
        product_id,
        price,
        qty,
        note: n,
        options,
        discount_pct: discount_pct || 0,
      })),
      ...extra,
    };
  }

  // Data nota dari isi kasir saat ini, bentuknya sama dengan GET /bills/:id
  function snapshot(id, extra = {}) {
    return {
      billId: id,
      table_code: table.value?.code ?? null,
      order_type: orderType.value ?? "dine_in",
      guests: guests.value,
      customer_name: customer.value?.name ?? null,
      note: note.value || null,
      grand_total: total.value,
      created_at: new Date().toISOString(),
      billItems: lines.value.map((l, idx) => ({
        id: idx,
        name: l.name,
        qty: l.qty,
        price: l.price,
        discount_pct: l.discount_pct || 0,
        note: l.note,
        options: l.options,
      })),
      ...extra,
    };
  }

  // Simpan sebagai pending (opsional sekaligus kirim ke dapur). Mengembalikan id bill.
  async function save(employeeId, { sendToKitchen = false } = {}) {
    saving.value = true;
    try {
      const json = await api("/bills", { method: "POST", timeout: 20000, body: payload(employeeId, { sendToKitchen }) });
      return billId.value ?? json.data?.id;
    } finally {
      saving.value = false;
    }
  }

  // Finalisasi pembayaran. Mengembalikan id bill yang sudah dibayar.
  async function pay(employeeId, paymentMethod) {
    saving.value = true;
    try {
      const json = await api("/bills", { method: "POST", timeout: 20000, body: payload(employeeId, { paymentMethod }) });
      const id = json.data?.id ?? billId.value;
      // Balasan terpotong di tengah jalan: perlakukan sama seperti koneksi putus
      if (!id) throw Object.assign(new Error("Koneksi ke server terputus."), { noResponse: true });
      return id;
    } finally {
      saving.value = false;
    }
  }

  return {
    billId,
    lines,
    customer,
    table,
    orderType,
    guests,
    note,
    kitchenStatus,
    dirty,
    saving,
    subtotal,
    discountTotal,
    tax,
    total,
    itemCount,
    isEmpty,
    addLine,
    changeQty,
    replaceLine,
    setDiscount,
    removeLine,
    setTable,
    setOrderType,
    setCustomer,
    setNote,
    setGuests,
    reset,
    loadBill,
    fetchAndLoad,
    save,
    pay,
    snapshot,
  };
});
