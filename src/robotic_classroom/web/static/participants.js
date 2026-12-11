(() => {
  'use strict';
  const Z = window.Zee, grid = Z.$('participantGrid'), tiles = new Map();
  let epoch = 0;
  function remove(id) {
    const tile = tiles.get(id);
    if (!tile) return;
    if (tile.url) URL.revokeObjectURL(tile.url);
    tile.card.remove(); tiles.delete(id);
  }
  function clear() {
    epoch++;
    [...tiles.keys()].forEach(remove);
    Z.$('participantsEmpty').hidden = false;
  }
  document.addEventListener('accesschanged', clear);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
  window.addEventListener('pagehide', clear);
  Z.poll(async () => {
    const attempt = epoch;
    try {
      const result = await Z.api('/api/conference/participants');
      if (attempt !== epoch) return;
      const ids = new Set(result.participants.map(person => person.session_id)
        .filter(id => id !== Z.sessionId));
      [...tiles.keys()].filter(id => !ids.has(id)).forEach(remove);
      Z.$('participantsEmpty').hidden = ids.size > 0;
      await Promise.all([...ids].map(async (id, index) => {
        try {
          const blob = await Z.api(`/api/conference/participants/${encodeURIComponent(id)}/frame`, {responseType: 'blob'});
          if (attempt !== epoch) return;
          let tile = tiles.get(id);
          if (!tile) {
            const card = document.createElement('figure'), image = document.createElement('img');
            const label = document.createElement('figcaption');
            image.alt = `Remote participant ${index + 1}`; label.textContent = image.alt;
            card.append(image, label); grid.append(card);
            tile = {card, image, url: null}; tiles.set(id, tile);
          }
          const previous = tile.url;
          tile.url = URL.createObjectURL(blob); tile.image.src = tile.url;
          if (previous) URL.revokeObjectURL(previous);
        } catch (error) {
          remove(id);
          if (error.status !== 404) throw error;
        }
      }));
    } catch (error) { clear(); throw error; }
  }, 250);
  Z.$('displayFullscreen').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await Z.$('participantDisplay').requestFullscreen();
    } catch (_) { Z.notice('Full screen is unavailable in this browser.', 'warning'); }
  };
})();
