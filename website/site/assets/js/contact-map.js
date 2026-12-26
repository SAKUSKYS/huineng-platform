/* 用跳转链接的高德坐标生成预览，避免两处定位不一致。 */
(function () {
  const box = document.querySelector('.map-box');
  if (!box) return;
  const preview = box.querySelector('.map-box__preview');
  const target = new URL(box.querySelector('.map-box__link').href);
  const [lng, lat] = target.searchParams.get('position').split(',');
  const url = new URL('https://www.amap.com/ssr/embed/place');
  url.search = new URLSearchParams({
    lng, lat, name: '奋进路88号', address: '乐清市' + target.searchParams.get('name'),
    zoom: '16', platform: 'pc', src: 'huineng'
  });

  let nearby = false;
  function showMap() {
    if (!nearby || !navigator.onLine || preview.querySelector('iframe')) return;
    const frame = document.createElement('iframe');
    frame.title = '汇能智能周边地图';
    frame.tabIndex = -1;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.src = url.href;
    preview.append(frame);
  }
  new IntersectionObserver(([entry]) => {
    nearby = entry.isIntersecting;
    showMap();
  }, { rootMargin: '300px 0px' }).observe(box);
  window.addEventListener('offline', () => preview.querySelector('iframe')?.remove());
  window.addEventListener('online', showMap);
})();
