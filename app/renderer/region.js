    const box = document.getElementById('box'), dim = document.getElementById('dim'), tip = document.getElementById('tip');
    let s = null;
    const rect = (e) => {
      const x = Math.min(s.x, e.clientX), y = Math.min(s.y, e.clientY);
      return [x, y, Math.abs(e.clientX - s.x), Math.abs(e.clientY - s.y)];
    };
    addEventListener('mousedown', (e) => { s = { x: e.clientX, y: e.clientY }; dim.style.display = 'none'; tip.style.display = 'none'; box.style.display = 'block'; });
    addEventListener('mousemove', (e) => {
      if (!s) return;
      const [x, y, w, h] = rect(e);
      Object.assign(box.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
      document.getElementById('size').textContent = `${Math.round(w)} × ${Math.round(h)}`;
    });
    addEventListener('mouseup', (e) => {
      if (!s) return;
      const r = rect(e);
      s = null;
      if (r[2] < 40 || r[3] < 40) { box.style.display = 'none'; dim.style.display = ''; tip.style.display = ''; return; }
      window.studio.regionPicked(r.map((v) => Math.round(v)));
    });
    addEventListener('keydown', (e) => { if (e.key === 'Escape') window.studio.regionPicked(null); });
  