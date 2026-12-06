// Kopfzeile: verschwindet beim Hinunterscrollen, erscheint wieder ganz oben,
// beim Hochscrollen (Handy) oder wenn die Maus an den oberen Fensterrand fährt (Desktop).
(function () {
  const h = document.getElementById('top');
  if (!h) return;
  let lastY = window.scrollY;
  const set = (hidden) => h.classList.toggle('hidden', hidden);
  window.addEventListener('scroll', () => {
    const y = window.scrollY;
    if (y < 10) set(false);
    else if (y > lastY + 4 && !h.matches(':hover')) set(true);
    else if (y < lastY - 30) set(false); // deutlich hochscrollen zeigt die Kopfzeile
    lastY = y;
  }, { passive: true });
  window.addEventListener('mousemove', (e) => {
    if (e.clientY < 16) set(false);
    else if (window.scrollY > 10 && e.clientY > h.offsetHeight + 40) set(true);
  }, { passive: true });
})();
