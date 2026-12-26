<script setup lang="ts">
import { computed, useId } from 'vue'
import { isDistributionProject } from './projectProfile'

const props = defineProps<{ transform: string; labelWindow: { left: number; top: number; right: number; bottom: number } | null }>()
const gridId = useId()
const roads = [
  'M-260 535 C-24 520 120 529 278 493S530 382 718 400 1020 488 1310 348',
  'M124 -190 C182 45 161 178 229 351S353 645 362 880',
  'M-260 133 C-42 133 127 165 329 139S647 150 794 110 1064 19 1374 73',
  'M786 -140 C755 82 819 190 920 269S1127 373 1224 618',
]
const localRoads = [
  'M-110 348 C76 353 144 298 271 309S418 366 537 342 617 310 743 329',
  'M294 -80 L307 142 323 239 353 316 380 454 418 677',
  'M-34 229 C97 200 174 252 295 219S498 191 573 218',
  'M479 97 C477 185 482 266 505 355S571 528 582 677',
  'M609 128 C639 208 653 281 658 377 L684 556',
  'M752 232 C810 246 844 224 884 218S1031 172 1170 164',
  'M742 488 C823 472 889 508 981 521S1183 505 1297 455',
  'M912 294 C959 302 1001 286 1063 260L1180 219',
]
const parcels = [
  'M46 374 L148 357 198 456 155 496 24 499Z',
  'M118 359 L190 342 248 449 211 471Z',
  'M249 330 L331 341 355 434 293 468Z',
  'M78 242 L181 264 207 304 123 317 40 328Z',
  'M313 183 L467 171 472 247 338 282Z',
  'M342 295 L477 267 487 342 383 379Z',
  'M401 417 L503 371 541 433 419 476Z',
  'M539 215 L626 233 646 321 559 331Z',
  'M692 186 L785 147 819 214 745 243Z',
  'M810 154 L917 120 944 191 861 215Z',
  'M944 207 L1040 179 1092 229 1004 267Z',
  'M952 306 L1043 283 1109 257 1158 310 1057 367Z',
  'M718 425 L781 432 864 476 794 499 709 475Z',
  'M352 513 L421 495 467 577 401 615Z',
  'M437 492 L531 456 573 538 483 582Z',
  'M491 601 L579 559 613 633 546 669Z',
]
const yards = [
  { x: 97, y: 393, w: 84, h: 57, angle: -12, rows: 2, cols: 3 },
  { x: 214, y: 372, w: 93, h: 67, angle: -13, rows: 2, cols: 4 },
  { x: 105, y: 268, w: 92, h: 39, angle: 8, rows: 2, cols: 3 },
  { x: 389, y: 206, w: 111, h: 63, angle: -9, rows: 2, cols: 3 },
  { x: 419, y: 318, w: 86, h: 47, angle: -14, rows: 2, cols: 2 },
  { x: 475, y: 426, w: 94, h: 39, angle: -22, rows: 1, cols: 3 },
  { x: 590, y: 281, w: 65, h: 61, angle: -12, rows: 3, cols: 2 },
  { x: 755, y: 202, w: 65, h: 58, angle: -20, rows: 2, cols: 2 },
  { x: 875, y: 160, w: 99, h: 56, angle: -19, rows: 2, cols: 4 },
  { x: 1009, y: 223, w: 102, h: 60, angle: -17, rows: 2, cols: 3 },
  { x: 1033, y: 319, w: 131, h: 60, angle: -16, rows: 2, cols: 5 },
  { x: 447, y: 552, w: 72, h: 70, angle: -18, rows: 3, cols: 3 },
  { x: 511, y: 505, w: 60, h: 63, angle: -19, rows: 2, cols: 2 },
  { x: 757, y: 451, w: 77, h: 48, angle: 14, rows: 2, cols: 3 },
]
const greens = [
  'M-40 530 Q154 508 173 562T272 720L-60 770Z', 'M26 -20 L110 128 48 154 -110 94Z',
  'M268 98 Q413 133 517 56 L493 -60 265 -40Z', 'M667 23 Q767 -2 790 45L724 135 659 100Z',
  'M814 516 Q938 544 987 578 1126 564 L1105 733 804 725Z', 'M1020 -25 L1157 6 1229 118 1097 91Z',
  'M679 265 L712 253 754 307 745 350 693 342Z', 'M169 210 L199 174 274 163 274 209 219 244Z',
]
const trees = Array.from({ length: 76 }, (_, index) => {
  const side = index % 3
  return {
    x: side === 0 ? 34 + index * 3.22 : side === 1 ? 830 + index * 3.1 : 297 + index * 2.2,
    y: side === 0 ? 578 + (index * 29 % 65) : side === 1 ? 568 + (index * 31 % 79) : 54 + (index * 43 % 55),
    r: 2.1 + index % 4,
  }
})
const annotations = [
  { x: 116, y: 360, label: '西区配电运维场' }, { x: 403, y: 213, label: '装备制造区' },
  { x: 500, y: 547, label: '综合仓储区' }, { x: 890, y: 151, label: '东区厂房' },
  { x: 1055, y: 338, label: isDistributionProject ? '配电运维区' : '光储充示意区' }, { x: 720, y: 606, label: '园区内河' },
  { x: 370, y: 485, label: '环园主路' }, { x: 458, y: 140, label: '滨河北路' },
]
const visibleAnnotations = computed(() => {
  const bounds = props.labelWindow
  return bounds ? annotations.filter(item => {
    const halfWidth = item.label.length * 8
    return item.x - halfWidth >= bounds.left && item.x + halfWidth <= bounds.right && item.y - 15 >= bounds.top && item.y + 5 <= bounds.bottom
  }) : []
})
</script>

<template>
  <g :transform="transform" aria-hidden="true" class="asset-sim-landscape">
    <defs>
      <pattern :id="gridId" width="32" height="32" patternUnits="userSpaceOnUse">
        <path d="M32 0H0V32" class="asset-sim-grid-line" />
      </pattern>
    </defs>
    <rect x="-3000" y="-3000" width="7000" height="7000" :fill="`url(#${gridId})`" />
    <g class="asset-sim-park"><path v-for="green in greens" :key="green" :d="green" /></g>
    <g class="asset-sim-parcel"><path v-for="parcel in parcels" :key="parcel" :d="parcel" /></g>
    <g class="asset-sim-water">
      <path class="asset-sim-bank" d="M598 -210C543 22 598 124 678 209S777 336 721 452 657 580 731 684 875 809 829 939" />
      <path class="asset-sim-river" d="M598 -210C543 22 598 124 678 209S777 336 721 452 657 580 731 684 875 809 829 939" />
      <path class="asset-sim-waterline" d="M587 -60C571 67 605 142 670 206S746 299 744 350 698 467 693 529 701 612 752 674" />
      <path class="asset-sim-waterline" d="M618 -60C604 75 631 139 702 219S780 301 768 370 726 480 725 532 729 611 774 669" />
      <path class="asset-sim-basin" d="M964 546Q1052 538 1129 566L1100 601 1016 624 952 590Z" />
    </g>
    <g class="asset-sim-roads">
      <path v-for="path in localRoads" :key="'edge' + path" :d="path" class="local-edge" />
      <path v-for="path in localRoads" :key="path" :d="path" class="local-fill" />
      <path v-for="path in roads" :key="'edge' + path" :d="path" class="main-edge" />
      <path v-for="path in roads" :key="path" :d="path" class="main-fill" />
      <path v-for="path in roads" :key="'line' + path" :d="path" class="main-line" />
    </g>
    <g v-for="yard in yards" :key="yard.x" :transform="`translate(${yard.x} ${yard.y}) rotate(${yard.angle})`" class="asset-sim-yard">
      <rect :x="-yard.w / 2" :y="-yard.h / 2" :width="yard.w" :height="yard.h" class="asset-sim-yard-pavement" />
      <template v-for="row in yard.rows" :key="row">
        <rect v-for="col in yard.cols" :key="col" :x="-yard.w / 2 + 4 + (col - 1) * yard.w / yard.cols"
          :y="-yard.h / 2 + 4 + (row - 1) * yard.h / yard.rows" :width="yard.w / yard.cols - 7"
          :height="yard.h / yard.rows - 8" class="asset-sim-building" />
      </template>
    </g>
    <g class="asset-sim-trees"><circle v-for="tree in trees" :key="tree.x" :cx="tree.x" :cy="tree.y" :r="tree.r" /></g>
    <g v-if="visibleAnnotations.length" class="asset-sim-map-names">
      <text v-for="name in visibleAnnotations" :key="name.label" :x="name.x" :y="name.y" text-anchor="middle">{{ name.label }}</text>
    </g>
  </g>
</template>
