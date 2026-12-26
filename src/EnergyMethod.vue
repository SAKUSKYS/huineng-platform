<template>
  <details class="energy-method">
    <summary>统计口径</summary>
    <div><slot /></div>
  </details>
</template>
<style scoped>
.energy-method { display: inline-block; max-width: 100%; color: var(--energy-soft); font-size: 12px; }
.energy-method summary { color: var(--energy-accent); cursor: pointer; padding-block: 6px; }
.energy-method div { max-width: 52em; line-height: 1.6; padding: 0 0 8px; }
@media print { .energy-method summary { display: none; } }
</style>
