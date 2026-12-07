<script setup>
import { ref, onMounted } from "vue";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import BrandLogo from "@/components/BrandLogo.vue";

const email = ref("");
const password = ref("");
const loading = ref(false);
const error = ref("");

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
  const { error: err } = await authClient.signIn.email({
    email: email.value,
    password: password.value,
  });
  loading.value = false;
  // On success, useSession() in App.vue updates and the app shell is rendered
  if (err) error.value = err.message ?? "Gagal masuk";
}
</script>

<template>
  <div class="flex min-h-dvh items-center justify-center p-6">
    <div class="w-full max-w-md rounded-[20px] border bg-card p-8 shadow-card">
      <div class="mb-8">
        <BrandLogo variant="light" class="!h-9" />
      </div>
      <h1 class="text-[28px] font-bold leading-tight">{{ trial?.google ? `Coba gratis ${hariGratis} hari` : "Login" }}</h1>
      <p class="mt-1 text-[15px] text-muted-foreground">
        {{ trial?.google ? "Daftar dengan Google, toko Anda langsung siap dipakai." : "Masuk dengan akun karyawan atau owner." }}
      </p>

      <template v-if="trial?.google">
        <a
          :href="`${API_URL}/trial/google`"
          class="mt-8 flex h-12 items-center justify-center gap-3 rounded-xl border bg-card text-base font-semibold hover:bg-muted/60"
        >
          <svg viewBox="0 0 48 48" class="size-5" aria-hidden="true">
            <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.4-.4-3.5z" />
            <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
            <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
            <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
          </svg>
          Lanjut dengan Google
        </a>
        <p class="mt-6 text-center text-sm text-muted-foreground">atau masuk sebagai karyawan</p>
      </template>

      <form class="grid gap-5" :class="trial?.google ? 'mt-4' : 'mt-8'" @submit.prevent="submit">
        <div class="grid gap-2">
          <Label for="email" class="text-sm">Email</Label>
          <Input
            id="email"
            v-model="email"
            type="email"
            autocomplete="email"
            placeholder="nama@email.com"
            class="h-12 rounded-xl bg-muted/60 text-base"
            required
          />
        </div>
        <div class="grid gap-2">
          <Label for="password" class="text-sm">Password</Label>
          <Input
            id="password"
            v-model="password"
            type="password"
            autocomplete="current-password"
            placeholder="Password"
            class="h-12 rounded-xl bg-muted/60 text-base"
            required
          />
        </div>
        <p v-if="error" class="text-sm text-destructive">{{ error }}</p>
        <Button type="submit" class="h-12 rounded-xl text-base" :disabled="loading">
          {{ loading ? "Memeriksa..." : "Masuk" }}
        </Button>
      </form>
    </div>
  </div>
</template>
