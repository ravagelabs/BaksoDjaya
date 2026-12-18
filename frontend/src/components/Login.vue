<script setup>
import { ref, computed, onMounted } from "vue";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import BrandLogo from "@/components/BrandLogo.vue";
import { Eye, EyeOff } from "@lucide/vue";

const email = ref("");
const password = ref("");
const loading = ref(false);
const error = ref("");
const lihatSandi = ref(false);
// Masa coba habis: beri jalan langsung ke WhatsApp untuk berlangganan (datanya masih disimpan)
const habis = ref(false);
const linkLangganan = computed(() => {
  const pesan = `Halo Ravage Works, masa coba Ravage POS saya sudah habis dan saya ingin berlangganan.${email.value ? ` Email saya ${email.value}.` : ""}`;
  return `https://wa.me/6287787066513?text=${encodeURIComponent(pesan)}`;
});

// Mode coba gratis: tombol Google + pesan kalau proses Google gagal (di POS live /trial/status tidak ada)
const API_URL = import.meta.env.VITE_API_URL || "";
const trial = ref(null); // { google, minutes }
const hariGratis = ref(7);
const GALAT = {
  google: "Belum berhasil masuk dengan Google. Silakan coba lagi.",
  "pakai-password": "Akun ini masuk dengan email dan password.",
  habis: "Masa coba gratis Anda sudah habis. Hubungi kami untuk berlangganan.",
  sering: "Terlalu banyak pendaftaran dari perangkat ini. Coba lagi nanti.",
  penuh: "Kuota coba gratis sedang penuh. Silakan hubungi kami.",
  "belum-siap": "Toko belum siap. Silakan coba lagi sebentar.",
};
onMounted(async () => {
  const galat = new URLSearchParams(window.location.search).get("galat");
  if (galat) error.value = GALAT[galat] ?? GALAT.google;
  habis.value = galat === "habis";
  try {
    const res = await fetch(`${API_URL}/trial/status`);
    const info = res.ok ? await res.json() : null;
    if (info?.trial) {
      trial.value = info;
      hariGratis.value = Math.round(info.minutes / 1440);
    }
  } catch {
    // bukan mode coba gratis
  }
});

async function submit() {
  loading.value = true;
  error.value = "";
  habis.value = false;
  const { error: err } = await authClient.signIn.email({
    email: email.value,
    password: password.value,
  });
  loading.value = false;
  // On success, useSession() in App.vue updates and the app shell is rendered
  if (err) error.value = err.message ?? "Gagal masuk";
  habis.value = err?.code === "TRIAL_EXPIRED";
}
</script>

<template>
  <div class="flex min-h-dvh items-center justify-center bg-[#f1f2f7] p-4 sm:p-6">
    <div
      class="grid w-full overflow-hidden rounded-[28px] bg-card shadow-card"
      :class="trial?.google ? 'max-w-5xl md:grid-cols-2' : 'max-w-md'"
    >
      <!-- Kiri: coba gratis lewat Google (hanya di mode coba gratis) -->
      <section v-if="trial?.google" class="relative flex flex-col bg-[#f2edfd] px-7 pt-9 sm:px-12 sm:pt-12">
        <BrandLogo variant="light" class="!h-10 self-start" />
        <h1 class="mt-10 text-[34px] font-extrabold leading-[1.1] tracking-tight sm:text-[44px]">
          Coba gratis {{ hariGratis }} hari
        </h1>
        <p class="mt-3 text-[16px] text-muted-foreground sm:text-[17px]">Daftarkan toko Anda dengan akun Google.</p>
        <a
          :href="`${API_URL}/trial/google`"
          class="mt-8 flex h-14 items-center justify-center gap-3 rounded-2xl border border-[#e3dcf7] bg-white text-[17px] font-semibold shadow-sm transition-transform duration-100 hover:bg-white/80 active:scale-[0.98]"
        >
          <svg viewBox="0 0 48 48" class="size-6" aria-hidden="true">
            <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.4-.4-3.5z" />
            <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
            <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
            <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
          </svg>
          Lanjut dengan Google
        </a>
        <img src="/brand/coba-pos.webp" alt="" class="[mask-image:linear-gradient(to_bottom,transparent,black_30%)] -mx-7 mt-auto w-[calc(100%+3.5rem)] max-w-none pt-8 sm:-mx-12 sm:w-[calc(100%+6rem)]" />
      </section>

      <!-- Kanan: masuk karyawan / owner -->
      <section class="flex flex-col justify-center px-7 py-10 sm:px-12 sm:py-14">
        <BrandLogo v-if="!trial?.google" variant="light" class="mb-8 !h-9 self-start" />
        <h2 class="text-[26px] font-extrabold leading-tight tracking-tight sm:text-[32px]">
          {{ trial?.google ? "Masuk sebagai karyawan" : "Login" }}
        </h2>
        <p v-if="!trial?.google" class="mt-1 text-[15px] text-muted-foreground">Masuk dengan akun karyawan atau owner.</p>

        <form class="mt-8 grid gap-5" @submit.prevent="submit">
          <div class="grid gap-2">
            <Label for="email" class="text-[15px]">Email</Label>
            <Input
              id="email"
              v-model="email"
              type="email"
              autocomplete="email"
              placeholder="nama@email.com"
              class="h-13 rounded-2xl bg-muted/60 text-base"
              required
            />
          </div>
          <div class="grid gap-2">
            <Label for="password" class="text-[15px]">Kata sandi</Label>
            <div class="relative">
              <Input
                id="password"
                v-model="password"
                :type="lihatSandi ? 'text' : 'password'"
                autocomplete="current-password"
                placeholder="Masukkan kata sandi"
                class="h-13 rounded-2xl bg-muted/60 pr-12 text-base"
                required
              />
              <button
                type="button"
                class="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-muted-foreground hover:text-foreground"
                :aria-label="lihatSandi ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'"
                @click="lihatSandi = !lihatSandi"
              >
                <EyeOff v-if="lihatSandi" class="size-5" />
                <Eye v-else class="size-5" />
              </button>
            </div>
          </div>
          <p v-if="error" class="text-sm text-destructive">{{ error }}</p>
          <a
            v-if="habis"
            :href="linkLangganan"
            target="_blank"
            rel="noopener"
            class="flex h-12 items-center justify-center rounded-2xl border border-primary text-[16px] font-semibold text-primary outline-none hover:bg-primary/5 focus-visible:ring-3 focus-visible:ring-ring/40"
          >
            Lanjut berlangganan lewat WhatsApp
          </a>
          <Button type="submit" class="mt-2 h-14 rounded-2xl text-[17px]" :disabled="loading">
            {{ loading ? "Memeriksa..." : "Masuk" }}
          </Button>
        </form>
      </section>
    </div>
  </div>
</template>
