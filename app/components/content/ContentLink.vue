<script setup lang="ts">
withDefaults(defineProps<{ href?: string; target?: string }>(), {
  href: '',
})
</script>

<template>
  <NuxtLink :href="href" :target="target" class="text-blue-dark underline">
    <slot />
  </NuxtLink>
</template>
