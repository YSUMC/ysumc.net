<script setup lang="ts">
const props = defineProps<{ time: Date; title?: string }>()
const values = ref(['00', '00', '00', '00'])
let timer: ReturnType<typeof setInterval> | undefined
const updateValues = () => {
  const diff = Math.max(0, props.time.getTime() - Date.now())
  values.value = [
    Math.floor(diff / 86400000),
    Math.floor(diff / 3600000) % 24,
    Math.floor(diff / 60000) % 60,
    Math.floor(diff / 1000) % 60,
  ].map((value) => String(value).padStart(2, '0'))
}
onMounted(() => {
  updateValues()
  timer = setInterval(updateValues, 1000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>
<template>
  <div class="not-prose w-full text-white">
    <div class="mx-auto max-w-4xl text-center">
      <h1 v-if="title" class="font-ysumc text-2xl md:text-5xl">{{ title }}</h1>
      <div class="mb-8 mt-14 flex items-end">
        <div v-for="(value, index) in values" :key="index" class="w-1/4">
          <span class="font-ysumc text-4xl md:text-6xl">{{ value }}</span>
          <p class="text-xl md:text-2xl">
            {{ ['天', '时', '分', '秒'][index] }}
          </p>
        </div>
      </div>
      <div class="text-center text-sm text-white md:text-xl"><slot /></div>
    </div>
  </div>
</template>
