<script setup lang="ts">
import { useId } from 'vue'
defineProps<{ solar:boolean; direction:number; soc?:number|null }>()
const id = useId()
const href = (name:string) => '#' + id + name
const paint = (name:string) => 'url(' + href(name) + ')'
</script>
<template>
  <svg viewBox="0 0 750 225" aria-hidden="true" :data-direction="direction" :class="{ active: direction, charging: direction < 0 }">
    <defs>
      <pattern :id="id+'grid'" width="64" height="32" patternUnits="userSpaceOnUse">
        <path d="M0 16L32 0L64 16L32 32Z" stroke="#6fbeed" stroke-width=".6" fill="none"/>
      </pattern>
      <linearGradient :id="id+'steel'" x2=".3" y2="1">
        <stop stop-color="#e1f7ff"/><stop offset=".5" stop-color="#a1d2f0"/><stop offset="1" stop-color="#5290b9"/>
      </linearGradient>
      <linearGradient :id="id+'wall'" x2=".3" y2="1">
        <stop stop-color="#588abd"/><stop offset="1" stop-color="#1a4267"/>
      </linearGradient>
      <linearGradient :id="id+'glass'" x2=".9" y2="1">
        <stop stop-color="#93e4ff"/><stop offset=".28" stop-color="#317dd0"/><stop offset=".8" stop-color="#154a89"/><stop offset="1" stop-color="#1564aa"/>
      </linearGradient>
      <g :id="id+'base'">
        <path d="M-94 0L0 -41L94 0V9L0 50L-94 9Z" fill="#0b233d" stroke="#6dbce4"/>
        <path d="M-94 0L0 -41L94 0L0 41Z" fill="#154167" stroke="#98d6ef" stroke-width="1.6"/>
        <path d="M-65 19L0 47L65 19" stroke="currentColor" stroke-width="3" fill="none"/>
      </g>
      <g :id="id+'array'">
        <path d="M-52 0V-52M46 0V-52M-52 -4L46 -47M46 -4L-52 -47" stroke="#99c6d9" stroke-width="3" fill="none"/>
        <path d="M-84 -17L43 -17L84 -73L-43 -73Z" :fill="paint('glass')" stroke="#d3f6ff" stroke-width="2"/>
        <g stroke="#c3efff" fill="none">
          <path v-for="n of 17" :key="n" :d="'M'+(-84+127*n/18)+' -17l41 -56'" :stroke-width="n%3 ? .55 : 1.8"/>
          <path v-for="n of 7" :key="n" :d="'M'+(-84+41*n/8)+' '+(-17-7*n)+'h127'" :stroke-width="n===4 ? 1.5 : .65"/>
        </g>
        <path d="M-84 -16H43L84 -72" fill="none" stroke="#82add0" stroke-width="3"/>
      </g>
      <g :id="id+'rack'">
        <path d="M0 0L-48 -18V-132L0 -114Z" :fill="paint('steel')" stroke="#d6efff"/>
        <path d="M0 0L32 -16V-130L0 -114Z" :fill="paint('wall')" stroke="#85bdde"/>
        <path d="M-48 -132L-16 -148L32 -130L0 -114Z" fill="#daf3ff" stroke="#e4ffff"/>
        <g transform="matrix(1 .375 0 1 -48 -132)">
          <rect x="4" y="7" width="40" height="100" fill="#0e2c47"/>
          <g v-for="i in 10" :key="i" :transform="'translate(6 '+(108-i*10)+')'">
            <rect width="36" height="7" fill="#527ca0"/>
            <rect width="29" height="5" x="1" y="1" :fill="soc != null && i*10<=soc ? '#4ee7ce' : '#254964'"/>
            <circle cx="33" cy="3" r="1" fill="#d8edff"/>
          </g>
        </g>
        <path v-for="n in 8" :key="n" :d="'M5 '+(-99+4*n)+'l21 -10'" stroke="#163351" stroke-width="2"/>
      </g>
      <g :id="id+'pcs'">
        <path d="M8 4L-55 -21V-133L8 -108Z" :fill="paint('steel')" stroke="#e1faff" stroke-width="2"/>
        <path d="M8 4L58 -21V-133L8 -108Z" :fill="paint('wall')" stroke="#80bbde"/>
        <path d="M-55 -133L-5 -158L58 -133L8 -108Z" fill="#cdebff" stroke="#effaff"/>
        <g transform="matrix(1 .397 0 1 -55 -133)">
          <path d="M4 5H59V106H4ZM4 16H59M4 52H59" stroke="#3774a3" fill="none" stroke-width="1.6"/>
          <rect x="11" y="22" width="41" height="24" fill="#113757"/>
          <path d="M16 34Q20 21 25 34T34 34T43 34" stroke="currentColor" stroke-width="2" fill="none"/>
          <circle cx="47" cy="28" r="2" fill="#a6ddff"/>
          <path d="M13 10H48M50 59V70" stroke="#144269" stroke-width="4"/>
          <path v-for="n of 5" :key="n" :d="'M13 '+(71+5*n)+'h36'" stroke="#25476b" stroke-width="2.5"/>
        </g>
        <g transform="matrix(1 -.5 0 1 9 -108)">
          <g v-for="n of 2" :key="n" :transform="'translate(24 '+(n*47-13)+')'">
            <circle r="18" fill="#103655" stroke="#73aecd" stroke-width="2"/>
            <path v-for="a of 6" :key="a" :transform="'rotate('+60*a+')'" d="M0 0Q-9 -10 0 -14Q7 -14 0 0" fill="#89bfdc"/>
            <circle r="3" fill="#c5eaff"/>
          </g>
        </g>
      </g>
      <g :id="id+'gridpole'" fill="none" stroke-linecap="round" stroke-linejoin="round">
        <path d="M-27 -3L-12 -63L-9 -122L0 -162L10 -122L13 -63L28 -3M-23 -21H24M-12 -63H13M-10 -93H11M-9 -122H10M-5 -143H5" stroke="#c3e4fa" stroke-width="3"/>
        <path d="M-27 -3L13 -63L-10 -93L10 -122L-5 -143L0 -162L5 -143L-9 -122L11 -93L-12 -63L28 -3M-18 -40H19M-20 -30L28 -3M20 -30L-27 -3" stroke="#8fbfdc" stroke-width="2"/>
        <g v-for="y in [-126,-98,-69]" :key="y" :transform="'translate(0 '+y+')'">
          <path d="M-52 0L-8 -11H8L52 0ZM-43 0l11 -5 7 5 6 -8 8 8M43 0l-11 -5 -7 5 -6 -8 -8 8" stroke="#a6d9f2" stroke-width="2"/>
          <path d="M-47 2v16M47 2v16" stroke="#87bedf" stroke-width="5" stroke-dasharray="2 2"/>
        </g>
        <path d="M-35 -3h15M21 -3h15" stroke="#b5dfff" stroke-width="5"/>
      </g>
    </defs>
    <rect y="12" width="750" height="210" :fill="paint('grid')" class="blueprint"/>
    <g fill="none" stroke-linecap="round">
      <path d="M172 157H581" stroke="currentColor" opacity=".2" stroke-width="16"/>
      <path d="M172 157H581" stroke="currentColor" stroke-width="3"/>
      <path v-if="direction" class="pulse" d="M172 157H581" stroke="#efffff" stroke-width="5" stroke-dasharray="11 50"/>
      <path v-for="x in [250,500]" v-if="direction" :key="x" :transform="'translate('+x+' 137) scale('+direction+' 1)'" d="M-10 -6l7 6 -7 6M0 -6l7 6 -7 6" stroke="currentColor" stroke-width="3"/>
    </g>
    <use :href="href('base')" x="125" y="157"/>
    <g v-if="solar">
      <use :href="href('array')" transform="translate(139 110) skewY(12)"/>
      <use :href="href('array')" transform="translate(110 160) skewY(12)"/>
    </g>
    <g v-else>
      <use :href="href('rack')" x="107" y="148"/>
      <use :href="href('rack')" x="157" y="167"/>
    </g>
    <ellipse cx="375" cy="162" rx="114" ry="48" stroke="currentColor" stroke-width="2" stroke-dasharray="4 5" fill="none"/>
    <use :href="href('base')" x="375" y="157"/>
    <use :href="href('pcs')" x="375" y="173"/>
    <use :href="href('base')" x="625" y="157"/>
    <use :href="href('gridpole')" x="625" y="173"/>
  </svg>
</template>
<style scoped>
svg { width:100%; height:100%; min-height:0; color:#577994 }
svg.active { color:#42d9fa }
svg.charging { color:#50e4bf }
.blueprint { opacity:.3;mask-image:linear-gradient(transparent,#000 68%,transparent) }
.pulse { animation:transfer 1.35s linear infinite }
.charging .pulse { animation-direction:reverse }
@keyframes transfer { to {stroke-dashoffset:-61} }
@media (prefers-reduced-motion:reduce) { .pulse { animation:none } }
</style>
