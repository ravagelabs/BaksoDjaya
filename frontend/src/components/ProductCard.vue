<script setup>
import { computed } from "vue";
import { Plus } from "@lucide/vue";
import { formatRp, titleCase, assetUrl } from "@/lib/format";

const props = defineProps({
  product: { type: Object, required: true }, // item dari catalog.gridProducts
});

const emit = defineEmits(["open", "quickAdd"]);

const disabled = computed(() => !props.product.is_available);
</script>

<template>
  <div class="group relative flex flex-col" :class="disabled ? 'opacity-60' : ''">
    <button
      type="button"
      class="flex flex-1 flex-col rounded-2xl text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
      :disabled="disabled"
      :aria-label="`Sesuaikan ${titleCase(product.name)}`"
      @click="emit('open', product)"
    >
      <div class="relative overflow-hidden rounded-2xl bg-[#efe6dc]">
        <img
          :src="assetUrl(product.picture)"
          :alt="titleCase(product.name)"
          class="aspect-[4/3] w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
          loading="lazy"
        />
        <span
          v-if="disabled"
          class="absolute top-2 left-2 rounded-full bg-card px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs"
        >
          Stok habis
        </span>
      </div>
      <p class="mt-2 pr-12 text-[15px] font-semibold leading-snug md:mt-3 md:pr-14 md:text-[17px]">{{ titleCase(product.name) }}</p>
      <p class="tabular mt-0.5 pr-12 text-[14px] text-foreground/75 md:pr-14 md:text-[15px]">
        <span v-if="product.isPaket">mulai </span>{{ formatRp(product.price) }}
      </p>
    </button>
    <button
      type="button"
      class="absolute right-0 bottom-1 flex size-11 items-center justify-center rounded-xl border bg-card text-primary shadow-xs transition-colors hover:bg-primary hover:text-primary-foreground active:scale-95 disabled:pointer-events-none"
      :disabled="disabled"
      :aria-label="`Tambah ${titleCase(product.name)}`"
      @click="emit('quickAdd', product)"
    >
      <Plus class="size-5" />
    </button>
  </div>
</template>
