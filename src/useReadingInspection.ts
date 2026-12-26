import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { Point } from './model'

export function useReadingInspection(rows: Readonly<Ref<Point[]>>, preferred: () => Point | undefined) {
  const media = window.matchMedia('(max-width: 1260px)')
  const narrow = ref(media.matches)
  const open = ref(!media.matches)
  const pinned = ref('')
  const current = computed(() => rows.value.find(p => p.id === pinned.value) ?? preferred() ?? rows.value[0])
  // Keep focus on the same point across polling, even if a measured value changes the sort order.
  watch(() => current.value?.id, id => {
    if (id) pinned.value = id
    else if (narrow.value) open.value = false
  }, { immediate: true })
  function resize() {
    narrow.value = media.matches
    open.value = !narrow.value
  }
  media.addEventListener('change', resize)
  onBeforeUnmount(() => media.removeEventListener('change', resize))
  function inspect(point: Point) {
    pinned.value = point.id
    open.value = true
  }
  const showing = computed(() => Boolean(open.value && current.value))
  return { narrow, open, current, inspect, showing }
}
