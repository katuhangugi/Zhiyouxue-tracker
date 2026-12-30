(function () {
  if (window.__zyxBrowserFullscreenLoaded) return;
  window.__zyxBrowserFullscreenLoaded = true;

  // Native video controls already provide fullscreen. This fallback is for
  // custom players whose fullscreen button only changes CSS or calls a
  // player-specific API. It deliberately runs in the capture phase so the
  // request still has the original user gesture behind it.
  const fullscreenText = /(?:full\s*screen|fullscreen|全屏|退出全屏|全屏播放|放大屏幕)/i;
  const controlSelector = [
    'button', '[role="button"]', '[aria-label]', '[title]',
    '[data-action]', '[data-testid]', '[class*="full"]', '[class*="screen"]'
  ].join(',');

  function requestFullscreen(element) {
    if (!element || document.fullscreenElement) return;
    const request = element.requestFullscreen || element.webkitRequestFullscreen;
    if (typeof request !== 'function') return;
    try {
      const result = request.call(element);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (e) {}
  }

  function findVideo(control) {
    let node = control;
    for (let depth = 0; node && depth < 6; depth += 1, node = node.parentElement) {
      const video = node.matches && node.matches('video')
        ? node
        : node.querySelector && node.querySelector('video');
      if (video) return video;
    }
    return document.querySelector('video');
  }

  function labelFor(element) {
    if (!element) return '';
    return [
      element.innerText,
      element.textContent,
      element.getAttribute && element.getAttribute('aria-label'),
      element.getAttribute && element.getAttribute('title'),
      element.getAttribute && element.getAttribute('data-action'),
      element.getAttribute && element.getAttribute('data-testid'),
      element.className
    ].filter(Boolean).join(' ');
  }

  document.addEventListener('click', (event) => {
    try {
      const target = event.target;
      const control = target && target.closest ? target.closest(controlSelector) : null;
      if (!control || !fullscreenText.test(labelFor(control))) return;
      requestFullscreen(findVideo(control));
    } catch (e) {}
  }, true);

  // Double-clicking the media is the conventional browser fallback and is
  // useful when a custom player hides its controls until hover.
  document.addEventListener('dblclick', (event) => {
    try {
      const video = event.target && event.target.closest && event.target.closest('video');
      if (!video || document.fullscreenElement) return;
      event.preventDefault();
      requestFullscreen(video);
    } catch (e) {}
  }, true);

  const style = document.createElement('style');
  style.textContent = [
    'video:fullscreen { width:100vw !important; height:100vh !important; object-fit:contain !important; background:#000 !important; }',
    'video:-webkit-full-screen { width:100vw !important; height:100vh !important; object-fit:contain !important; background:#000 !important; }'
  ].join('\n');
  (document.head || document.documentElement).appendChild(style);
})();
