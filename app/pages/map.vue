<script setup lang="ts">
import type { MapPoint } from '~/data/map/types'
import type { HeaderVariant } from '#shared/header'

definePageMeta({ layout: false })
useSeoMeta({
  title: '像素燕大全导览图 - 燕山大学MC社',
  description: '像素燕大燕山大学复原计划交互式全导览图。',
  ogImage: '/image/gf.png',
})

const zoom = ref(0)
const selected = ref<MapPoint>()
const isOverview = computed(() => zoom.value <= 0.5 + Number.EPSILON)
const variant = computed<HeaderVariant>(() =>
  isOverview.value ? 'transparent' : 'light',
)
const barKey = computed(() => {
  if (selected.value) return selected.value.position.join(':')
  return isOverview.value ? 'title' : undefined
})
</script>

<template>
  <div class="h-dvh">
    <SiteHeader :variant="variant" />
    <MapOpenLayersCanvas
      @zoom="zoom = $event"
      @pointclick="selected = $event"
      @mapclick="selected = undefined"
    />
    <Transition name="map-bar" mode="out-in">
      <aside
        v-if="barKey"
        :key="barKey"
        class="fixed inset-x-0 bottom-0 z-[1000] bg-white/90 px-5 py-6 shadow-2xl backdrop-blur md:px-16 lg:flex lg:items-center lg:justify-between"
      >
        <div>
          <h1 class="font-ysumc text-xl md:text-2xl">
            {{
              selected
                ? selected.title
                : '《像素燕大：燕山大学复原计划》全导览图（2026）'
            }}
          </h1>
          <p v-if="!selected" class="mt-3 text-sm/relaxed md:text-base/relaxed">
            本图按照燕山大学2026年11月时的燕山大学复原，在当时未建成的建筑按已完成计，蓝本为其效果图。<br />
            新图补充了东校区新快递站与新浴池，西校区新快递站与老校门等建筑。不属于燕山大学行政管理范围内的建筑未予复原。<br />
            新时期的燕大，古典的飞檐与现代化的楼宇交相辉映，学子们在这里挥洒青春与汗水，让激情在传统与创新的碰撞中尽情绽放。<br />
            本图的园林设计不能准确反映燕山大学实际的园林设计。
          </p>
          <div v-else class="mt-3">
            <span
              v-for="tag in selected.label"
              :key="tag"
              class="mr-2 inline-block rounded bg-brand px-4 py-2 text-white"
              >{{ tag }}</span
            >
          </div>
        </div>
        <div v-if="!selected" class="mt-4 hidden gap-8 lg:flex">
          <div class="text-center">
            <img src="/icons/map/left-click.svg" class="mx-auto h-14" alt="" />
            <p class="mt-2 text-sm">按住左键拖动以移动</p>
          </div>
          <div class="text-center">
            <img
              src="/icons/map/middle-click.svg"
              class="mx-auto h-14"
              alt=""
            />
            <p class="mt-2 text-sm">鼠标滚轮可缩放大小</p>
          </div>
        </div>
        <p v-else class="mt-3 lg:mt-0 lg:text-right" v-html="selected.text" />
      </aside>
    </Transition>
  </div>
</template>

<style scoped>
.map-bar-enter-active,
.map-bar-leave-active {
  transition: transform 200ms ease-in-out;
}

.map-bar-enter-from,
.map-bar-leave-to {
  transform: translateY(100%);
}
</style>
