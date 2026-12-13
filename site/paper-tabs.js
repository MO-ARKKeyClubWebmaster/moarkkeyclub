/* Highlight the chapter currently in view without introducing a second scroller. */
(() => {
  const tabs = [...document.querySelectorAll('.section-tabs .section-tab')];
  if (!tabs.length) return;
  const pairs = tabs.map(tab => [tab, document.querySelector(tab.getAttribute('href'))]).filter(([, section]) => section);
  if (!pairs.length) return;
  let queued = false;
  function update() {
    queued = false;
    const cutoff = window.innerWidth <= 760 ? 310 : 260;
    let current = pairs[0][0];
    for (const [tab, section] of pairs) if (section.getBoundingClientRect().top <= cutoff) current = tab;
    for (const [tab] of pairs) tab.classList.toggle('active', tab === current);
  }
  window.addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(update); } }, { passive:true });
  window.addEventListener('resize', update, { passive:true });
  window.addEventListener('hashchange', () => setTimeout(update, 100));
  update();
})();
