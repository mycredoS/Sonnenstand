// Gemeinsame Bedienelemente: Ladeanzeige auf der Karte, Hinweis-Chip, «Mein Standort».

export function mapMessage(box) {
  const msg = document.createElement('div');
  msg.className = 'map-msg';
  msg.hidden = true;
  msg.innerHTML = '<span class="spin" aria-hidden="true"></span><span class="txt"></span><span class="bar"><span></span></span>';
  msg.setAttribute('role', 'status');
  box.appendChild(msg);
  const txt = msg.querySelector('.txt');
  const bar = msg.querySelector('.bar > span');
  return {
    show(text) {
      if (!text) { msg.hidden = true; return; }
      msg.hidden = false;
      txt.textContent = text.replace(/:\s*\d+\/\d+.*$/, '').replace(/ …$/, ' …');
      const m = /(\d+)\/(\d+)/.exec(text);
      const pm = /(\d+)\s*%/.exec(text);
      const f = m ? +m[1] / +m[2] : pm ? +pm[1] / 100 : null;
      msg.classList.toggle('indet', f === null);
      bar.style.width = f === null ? '35%' : Math.round(f * 100) + '%';
    },
    hide() { msg.hidden = true; },
  };
}

export function mapHint(box, onClick) {
  const h = document.createElement('button');
  h.type = 'button';
  h.className = 'map-hint';
  h.hidden = true;
  box.appendChild(h);
  h.addEventListener('click', () => onClick && onClick());
  return {
    show(text) { h.textContent = text; h.hidden = false; },
    hide() { h.hidden = true; },
  };
}

export function locateButton(btn, onPos, onError) {
  if (!('geolocation' in navigator)) { btn.hidden = true; return; }
  btn.addEventListener('click', () => {
    btn.disabled = true;
    navigator.geolocation.getCurrentPosition(
      (p) => { btn.disabled = false; onPos(p.coords.latitude, p.coords.longitude); },
      (e) => { btn.disabled = false; onError && onError(e.code === 1 ? 'Standortzugriff wurde nicht erlaubt.' : 'Standort nicht verfügbar.'); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });
}
