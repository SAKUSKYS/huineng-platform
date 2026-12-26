<script setup lang="ts">
defineProps<{ name: string; subject: string }>()
</script>

<template>
  <div class="screen-title">
    <h1 :title="name + ' · ' + subject + '监控大屏'"><span>{{ name }}</span> · {{ subject }}监控大屏</h1>
  </div>
</template>

<style scoped>
.screen-title { position:relative; justify-self:center; min-width:0; max-width:43cqw; }
.screen-title::after,.screen-title::before {
  content:""; pointer-events:none; position:absolute; top:50%; width:clamp(36px,5.5cqw,112px); height:12px;
  transform:translateY(-50%) skew(24deg);
  background:linear-gradient(90deg,transparent,var(--rule,#38749b)) left center / calc(100% - 20px) 1px no-repeat,
    linear-gradient(var(--rule,#38749b) 0 0) right 9px center / 4px 100% no-repeat,
    linear-gradient(var(--blue,#65d1fb) 0 0) right center / 4px 100% no-repeat;
}
.screen-title::before { right:calc(100% + 16px); }
.screen-title::after { left:calc(100% + 16px); transform:translateY(-50%) scaleX(-1) skew(24deg); }
h1 {
  display:flex; align-items:center; gap:.3em; margin:0; font-size:clamp(22px,2.1cqw,42px);
  line-height:1.28; font-weight:650; letter-spacing:.065em; white-space:nowrap;
}
h1 span { overflow:hidden; text-overflow:ellipsis; }
@container (max-width:1110px) {
  .screen-title::after,.screen-title::before { display:none; }
}
@container (max-width:940px) { h1 { font-size:18px; } }
@container (max-width:720px) {
  .screen-title { grid-area:1/1/2/-1; max-width:100%; }
}
</style>
