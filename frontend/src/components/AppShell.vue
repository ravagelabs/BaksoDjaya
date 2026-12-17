<script setup>
import { ref, computed, watchEffect, onMounted, onUnmounted } from "vue";
import { useRouter } from "vue-router";
import { History, LogOut, Users, Compass } from "@lucide/vue";
import { authClient } from "@/lib/auth-client";
import { api } from "@/lib/api";
import { OUTLET_NAME, setOutletName } from "@/lib/format";
import { useUiStore } from "@/stores/ui";
import { useOrderStore } from "@/stores/order";
import BrandLogo from "@/components/BrandLogo.vue";
import ShiftPopup from "@/components/ShiftPopup.vue";
import ToastHost from "@/components/ToastHost.vue";
import Sambutan from "@/components/Sambutan.vue";
import TurFitur from "@/components/TurFitur.vue";
import PilihPaketSheet from "@/components/PilihPaketSheet.vue";
import TideAsisten from "@/components/TideAsisten.vue";
import { terapkanWarna } from "@/lib/tema";
import { setCatatanNota } from "@/lib/format";
import { useCatalogStore } from "@/stores/catalog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const props = defineProps({
  user: { type: Object, required: true }, // { id, name, role }
});

const ui = useUiStore();
const order = useOrderStore();
const router = useRouter();

watchEffect(() => {
  ui.user = props.user;
});

// Kunci scroll halaman selama app terbuka (lihat .app-locked di style.css)
onMounted(() => document.documentElement.classList.add("app-locked"));
onUnmounted(() => document.documentElement.classList.remove("app-locked"));

const NAV = [
  { to: "/kasir", label: "Kasir" },
  { to: "/meja", label: "Meja" },
  { to: "/dapur", label: "Dapur" },
  { to: "/transaksi", label: "Transaksi" },
  { to: "/member", label: "Member" },
  { to: "/laporan", label: "Laporan" },
  { to: "/pengaturan", label: "Pengaturan" },
];
const menu = computed(() => [
  ...NAV.filter((n) => n.to !== "/member" || ui.memberAktif),
  ...(trial.value?.admin ? [{ to: "/admin", label: "Admin" }] : []),
]);

// ---- Mode coba gratis: nama usaha pendaftar + pengingat sisa hari (di POS live /trial/saya tidak ada) ----
const outletName = ref(OUTLET_NAME);
const trial = ref(null); // { namaUsaha, sisaHari, totalHari }
const trialDicek = ref(false); // jangan tampilkan nama default sebelum /trial/saya selesai
const sambutan = ref(false); // layar sambutan untuk toko yang baru dibuat
const tur = ref(null); // komponen tur fitur (untuk "Ulangi tur")
onMounted(() => order.muatDiskon());

// Tampilan toko yang diatur lewat Tide: warna utama + catatan nota
const catalog = useCatalogStore();
onMounted(async () => {
  try {
    const t = await api("/bantuan/tampilan");
    terapkanWarna(t.warna);
    setCatatanNota(t.catatanNota);
  } catch {
    // server lama tanpa /bantuan: pakai bawaan
  }
});
function tideBerubah({ tampilan, namaUsaha, alat }) {
  if (tampilan) {
    terapkanWarna(tampilan.warna);
    setCatatanNota(tampilan.catatanNota);
  }
  if (namaUsaha && trial.value) {
    setOutletName(namaUsaha);
    outletName.value = namaUsaha;
    trial.value = { ...trial.value, namaUsaha };
  }
  if (alat.some((a) => a.includes("menu"))) catalog.load(true);
  if (alat.some((a) => a.includes("meja")) && router.currentRoute.value.path === "/meja") router.go(0);
}
onMounted(async () => {
  try {
    const info = await api("/trial/saya");
    if (!info?.trial) return;
    setOutletName(info.namaUsaha);
    outletName.value = OUTLET_NAME;
    trial.value = info;
    ui.memberAktif = info.member !== false;
    // Server yang menentukan (penanda ?baru=1 di URL mudah hilang di HP)
    if (info.perluSambutan) sambutan.value = true;
  } catch {
    // bukan mode coba gratis
  } finally {
    trialDicek.value = true;
  }
});

function sambutanSelesai(namaUsaha) {
  sambutan.value = false;
  if (namaUsaha) {
    setOutletName(namaUsaha);
    outletName.value = OUTLET_NAME;
    trial.value = { ...trial.value, namaUsaha };
  }
  ui.toast(`Toko Anda siap. Gratis ${trial.value.totalHari} hari, mulai hari ini.`);
  router.replace({ query: {} });
}

// Hitung mundur masa coba: "6 hari 23:59:12", diperbarui tiap detik
const sekarang = ref(Date.now());
let detak;
onMounted(() => {
  detak = setInterval(() => (sekarang.value = Date.now()), 1000);
});
onUnmounted(() => clearInterval(detak));
const sisaWaktu = computed(() => {
  if (!trial.value?.expiresAt) return "";
  const ms = new Date(trial.value.expiresAt).getTime() - sekarang.value;
  if (ms <= 0) return "berakhir";
  const t = Math.floor(ms / 1000);
  const hari = Math.floor(t / 86400);
  const dua = (n) => String(n).padStart(2, "0");
  const jam = `${dua(Math.floor((t % 86400) / 3600))}:${dua(Math.floor((t % 3600) / 60))}:${dua(t % 60)}`;
  return `sisa ${hari > 0 ? `${hari} hari ` : ""}${jam}`;
});

// Chip masa coba di kepala: "Trial · sisa 6 hari"; kuning saat sisa 3 hari atau kurang
const sisaHari = computed(() => {
  if (!trial.value?.expiresAt) return null;
  return Math.max(0, Math.ceil((new Date(trial.value.expiresAt).getTime() - sekarang.value) / 86400_000));
});
const hampirHabis = computed(() => sisaHari.value !== null && sisaHari.value <= 3);
const labelTrial = computed(() => {
  if (sisaHari.value === null) return "Trial";
  if (sisaHari.value === 0) return "Trial berakhir";
  return `Trial · sisa ${sisaHari.value} hari`;
});

// Langganan: tombol membuka WhatsApp Ravage Works dengan pesan yang sudah terisi
const berlangganan = computed(() => trial.value?.paket === "langganan");
const aktifSampai = computed(() =>
  trial.value?.expiresAt
    ? new Date(trial.value.expiresAt).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })
    : "",
);
const menunggu = computed(() => trial.value?.pembayaran === "menunggu");
const lembarPaket = ref(false);
const linkLangganan = computed(() => {
  const pesan = `Halo Ravage Works, saya ingin berlangganan Ravage POS untuk ${trial.value?.namaUsaha ?? "usaha saya"} (${props.user.email ?? ""}).`;
  return `https://wa.me/6287787066513?text=${encodeURIComponent(pesan)}`;
});

const initials = computed(() =>
  (props.user.name ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("") || "?",
);

// ---- Akhiri shift & keluar: ringkasan shift berjalan, lalu simpan shift dan sign out ----
const showShift = ref(false);
const shiftLoading = ref(false);
const shiftError = ref("");
const shift = ref({ createdAt: null, endedAt: null });
const salesSummary = ref({ cash: 0, card: 0, qris: 0, total: 0 });

async function logout() {
  shiftError.value = "";
  shiftLoading.value = true;
  showShift.value = true;
  try {
    const { data, error: err } = await authClient.getSession();
    if (err || !data?.session) throw new Error(err?.message ?? "Sesi tidak ditemukan");

    const createdAt = new Date(data.session.createdAt);
    const endedAt = new Date();
    shift.value = { createdAt, endedAt };

    const params = new URLSearchParams({ from: createdAt.toISOString(), to: endedAt.toISOString() });
    const json = await api(`/bills/summary?${params}`);
    salesSummary.value = json.data; // { cash, card, qris, total }
  } catch (e) {
    shiftError.value = e.message;
  } finally {
    shiftLoading.value = false;
  }
}

async function confirmLogout() {
  shiftError.value = "";
  shiftLoading.value = true;
  try {
    await api("/shifts", {
      method: "POST",
      body: {
        created_at: shift.value.createdAt.toISOString(),
        ended_at: shift.value.endedAt.toISOString(),
      },
    });
    showShift.value = false;
    order.reset();
    // useSession() in App.vue updates, which renders Login again
    await authClient.signOut();
  } catch (e) {
    shiftError.value = e.message; // popup stays open so they can retry
  } finally {
    shiftLoading.value = false;
  }
}
</script>

<template>
  <div class="flex h-dvh flex-col overflow-hidden bg-card pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] print:h-auto print:overflow-visible">
    <header class="flex shrink-0 flex-wrap items-center gap-x-4 border-b md:gap-x-6 bg-card px-4 pt-[env(safe-area-inset-top)] text-foreground md:h-16 md:flex-nowrap md:px-6 md:pt-0 print:hidden">
      <RouterLink to="/kasir" class="flex shrink-0 items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
        <BrandLogo variant="light" class="!h-7 md:!h-8" />
      </RouterLink>

      <nav
        class="order-last -mx-4 flex h-10 w-[calc(100%+2rem)] items-stretch gap-1 overflow-x-auto px-2 [scrollbar-width:none] md:order-none md:mx-0 md:h-auto md:w-auto md:flex-1 md:justify-center md:gap-2 md:self-stretch md:px-0"
        aria-label="Menu utama"
      >
        <RouterLink
          v-for="item in menu"
          :key="item.to"
          v-slot="{ href, navigate, isActive }"
          :to="item.to"
          custom
        >
          <a
            :href="href"
            :data-tour="`nav-${item.to.slice(1)}`"
            class="relative flex shrink-0 items-center px-2.5 text-[14px] transition-colors md:px-4 md:text-[15px] outline-none focus-visible:bg-muted"
            :class="isActive ? 'font-semibold text-primary' : 'text-foreground/75 hover:text-foreground'"
            :aria-current="isActive ? 'page' : undefined"
            @click="navigate"
          >
            {{ item.label }}
            <span v-if="isActive" class="absolute inset-x-2.5 bottom-0 h-[2px] rounded-full bg-primary md:inset-x-4 md:bottom-2.5 md:h-[3px]" />
          </a>
        </RouterLink>
      </nav>

      <div class="ml-auto flex h-[52px] shrink-0 items-center gap-2.5 md:ml-0 md:h-auto md:gap-3">
        <span v-if="berlangganan" class="hidden text-[14px] text-muted-foreground lg:inline">
          Langganan aktif · s.d. {{ aktifSampai }}
        </span>
        <button
          v-else-if="trial"
          type="button"
          data-tour="langganan"
          :title="menunggu ? 'Bukti transfer sedang kami periksa.' : `Masa coba ${sisaWaktu}. Ketuk untuk melihat paket.`"
          class="flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold tabular-nums outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/40"
          :class="hampirHabis || menunggu ? 'bg-amber-50 text-amber-800 hover:bg-amber-100' : 'bg-primary/10 text-primary hover:bg-primary/15'"
          @click="lembarPaket = true"
        >
          <span class="size-1.5 rounded-full" :class="hampirHabis || menunggu ? 'bg-amber-500' : 'bg-primary'" aria-hidden="true" />
          {{ menunggu ? "Menunggu konfirmasi" : labelTrial }}
        </button>
        <span v-else-if="trialDicek" class="hidden text-[15px] font-medium lg:inline">{{ outletName }}</span>
        <DropdownMenu>
          <DropdownMenuTrigger
            class="flex size-8 items-center justify-center rounded-full bg-muted text-[12px] font-semibold text-foreground/80 outline-none hover:bg-muted/70 focus-visible:ring-3 focus-visible:ring-ring/40 md:size-9 md:text-[13px]"
            :aria-label="`Akun ${user.name}`"
          >
            {{ initials }}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-60">
            <DropdownMenuLabel>
              <p class="text-sm font-semibold">{{ user.name }}</p>
              <p class="text-xs font-normal text-muted-foreground">{{ outletName }} · <span class="capitalize">{{ user.role }}</span></p>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem @select="router.push('/pengaturan')">
              <History /> Riwayat shift
            </DropdownMenuItem>
            <DropdownMenuItem @select="router.push('/kasir').then(() => tur?.ulangi())">
              <Compass /> Ulangi tur aplikasi
            </DropdownMenuItem>
            <DropdownMenuItem v-if="trial?.admin" @select="router.push('/admin')">
              <Users /> Pelanggan Ravage POS
            </DropdownMenuItem>
            <DropdownMenuItem @select="logout">
              <LogOut /> Akhiri shift & keluar
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>

    <main class="min-h-0 flex-1 overflow-hidden print:overflow-visible">
      <RouterView />
    </main>

    <ShiftPopup
      v-model:open="showShift"
      :created-at="shift.createdAt"
      :ended-at="shift.endedAt"
      :summary="salesSummary"
      :loading="shiftLoading"
      :error="shiftError"
      :unsaved-items="order.dirty ? order.lines.length : 0"
      @confirm-logout="confirmLogout"
    />

    <Sambutan v-if="sambutan && trial" :nama-usaha="trial.namaUsaha" :total-hari="trial.totalHari" @selesai="sambutanSelesai" />

    <TurFitur ref="tur" :user-id="user.id" :ditahan="sambutan || showShift" />

    <PilihPaketSheet
      v-if="trial && !berlangganan"
      v-model:open="lembarPaket"
      :sisa-hari="sisaHari"
      :total-hari="trial.totalHari"
      :wa-link="linkLangganan"
      @terkirim="trial = { ...trial, pembayaran: 'menunggu' }"
    />

    <TideAsisten :nama-user="props.user.name ?? ''" :wa-link="linkLangganan" @berubah="tideBerubah" />

    <ToastHost />
  </div>
</template>
