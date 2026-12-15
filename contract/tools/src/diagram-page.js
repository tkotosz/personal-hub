// The diagram page's own script, inlined by diagram.ts into the page it writes. It reads the
// platform data the page carries (#platform-data) and adds what needs a browser to the drawing:
// picking a box (its event partners light up along the rails, the side panel says what it is),
// picking one of the proxy's routes, moving (drag) and zooming (wheel), Fit.
// Plain browser JavaScript, no dependencies; diagram.ts computes every position.

(() => {
  const data = JSON.parse(document.getElementById('platform-data').textContent);
  const NS = 'http://www.w3.org/2000/svg';
  const board = document.getElementById('board');
  const view = document.getElementById('view');
  const overlay = document.getElementById('overlay');
  const panel = document.getElementById('panel');
  const services = Object.fromEntries(data.services.map((s) => [s.name, s]));
  const parts = Object.fromEntries(data.parts.map((p) => [p.name, p]));

  const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const code = (text) => `<code>${esc(text)}</code>`;
  const link = (name) => `<a data-go="${esc(name)}">${esc(name)}</a>`;
  const outside = (ids) => ids.map((id) => data.outside[id] ?? id).join(', ');
  const chip = (key) => view.querySelector(`.chip[data-key="${CSS.escape(key)}"]`);
  const routeRow = (i) => view.querySelector(`.route-row[data-route="${i}"]`);
  const routeWires = (i) => view.querySelectorAll(`.wire[data-route="${i}"]`);

  // ---------- picking ----------

  /** An event's way along the rails: down to the sender's rail, along (and the trunk), up to the receiver. */
  function eventPath(from, to) {
    const a = data.boxes[from];
    const b = data.boxes[to];
    const ay = data.rails[from];
    const by = data.rails[to];
    const ax = a.x + a.w - data.tap;
    const bx = b.x + b.w - data.tap;
    const points =
      ay === by
        ? [[ax, a.y + a.h], [ax, ay], [bx, by], [bx, b.y + b.h]]
        : [[ax, a.y + a.h], [ax, ay], [data.trunk, ay], [data.trunk, by], [bx, by], [bx, b.y + b.h]];
    const line = document.createElementNS(NS, 'path');
    line.setAttribute('class', 'wire w-event lit');
    line.setAttribute('d', 'M' + points.map((p) => p.join(' ')).join(' L'));
    line.setAttribute('marker-end', 'url(#arrow-event)');
    overlay.appendChild(line);
  }

  function clear() {
    overlay.replaceChildren();
    view.classList.remove('dim');
    view.querySelectorAll('.chip').forEach((c) => c.classList.remove('selected', 'partner', 'target'));
    view.querySelectorAll('.route-row, .wire').forEach((c) => c.classList.remove('selected', 'lit'));
  }

  function lightRoute(i) {
    routeRow(i)?.classList.add('selected');
    routeWires(i).forEach((w) => w.classList.add('lit'));
  }

  function select(key) {
    clear();
    if (!key || !(key in data.boxes)) {
      history.replaceState(null, '', location.pathname + location.search);
      overview();
      return;
    }
    history.replaceState(null, '', '#' + encodeURIComponent(key));
    view.classList.add('dim');
    chip(key)?.classList.add('selected');
    data.routes.forEach((r, i) => {
      if (r.target === key || r.checkedBy === key) lightRoute(i);
    });
    const service = services[key];
    if (service) {
      const sends = data.links.filter((l) => l.from === key);
      const gets = data.links.filter((l) => l.to === key);
      const pairs = new Set([...sends, ...gets].map((l) => `${l.from}\n${l.to}`));
      for (const pair of pairs) {
        const [from, to] = pair.split('\n');
        chip(from === key ? to : from)?.classList.add('partner');
        eventPath(from, to);
      }
      servicePanel(service, sends, gets);
    } else {
      partPanel(key);
    }
  }

  function selectRoute(i) {
    clear();
    const route = data.routes[i];
    history.replaceState(null, '', location.pathname + location.search);
    view.classList.add('dim');
    chip('proxy')?.classList.add('selected');
    chip(route.target)?.classList.add('target');
    if (route.checkedBy) chip(route.checkedBy)?.classList.add('target');
    lightRoute(i);
    const checked = route.checkedBy
      ? `${link(route.checkedBy)}: the login, then the owner's token in its place`
      : `<span class="none">nothing at the door${services[route.target] ? `: ${esc(route.target)} checks what it needs itself` : ''}</span>`;
    panel.innerHTML = `<h2>${code(route.address)}</h2><div class="kind">a route of the proxy</div>
      <h3>Goes to</h3><p>${link(route.target)}</p>
      <h3>Checked first by</h3><p>${checked}</p>`;
  }

  // ---------- the panel ----------

  function eventList(list, side) {
    if (list.length === 0) return '<p class="none">none</p>';
    const byPattern = new Map();
    for (const l of list) {
      const pattern = side === 'sends' ? l.published : l.consumed;
      byPattern.set(pattern, [...(byPattern.get(pattern) ?? []), side === 'sends' ? l.to : l.from]);
    }
    const arrow = side === 'sends' ? '→' : '←';
    return `<ul>${[...byPattern].map(([pattern, names]) => `<li>${code(pattern)} <span class="to">${arrow} ${[...new Set(names)].map(link).join(', ')}</span></li>`).join('')}</ul>`;
  }

  function servicePanel(s, sends, gets) {
    const unheard = s.publishes.filter((p) => !sends.some((l) => l.published === p));
    const unsent = s.consumes.filter((c) => !gets.some((l) => l.consumed === c));
    const files = [...s.reads.map((f) => `reads ${f === '*' ? 'every folder' : code(f + '/')}`), ...s.writes.map((f) => `writes ${code(f + '/')}`)];
    const routes = data.routes.filter((r) => r.target === s.name);
    const runs = [s.worker ? 'worker' : '', s.migrate ? 'migrations' : ''].filter(Boolean);
    panel.innerHTML = `<h2>${esc(s.name)}</h2>
      <div class="kind">${s.platform ? 'platform service' : 'app'}${runs.length ? ' · with ' + runs.join(' and ') : ''}</div>
      <p>${esc(s.description)}</p>
      <h3>APIs and tools</h3><p>${[s.admin ? 'admin API' : '', s.public ? 'public API' : '', s.tools.length ? 'tools: ' + esc(s.tools.join(', ')) : ''].filter(Boolean).join('; ') || '<span class="none">none</span>'}</p>
      ${routes.length ? `<h3>Own routes</h3><ul>${routes.map((r) => `<li>${code(r.address)}${r.checkedBy ? ` <span class="to">(${link(r.checkedBy)} first)</span>` : ''}</li>`).join('')}</ul>` : ''}
      <h3>Sends events to</h3>${eventList(sends, 'sends')}
      ${unheard.length ? `<p class="none">nobody listens yet: ${unheard.map(code).join(' ')}</p>` : ''}
      <h3>Listens to</h3>${eventList(gets, 'gets')}
      ${unsent.length ? `<p class="none">no sender yet: ${unsent.map(code).join(' ')}</p>` : ''}
      <h3>Files</h3>${files.length ? `<ul>${files.map((f) => `<li>${f}</li>`).join('')}</ul>` : '<p class="none">no grants to other folders</p>'}
      <h3>Outside services</h3>${s.external.length ? `<p>${esc(outside(s.external))}</p>` : '<p class="none">none</p>'}`;
  }

  function partPanel(name) {
    const p = parts[name];
    if (!p) {
      const caller = name.replace(/^caller:/, '');
      panel.innerHTML = `<h2>${esc(caller)}</h2><div class="kind">a caller</div><p>Reaches the platform over HTTPS through the proxy.</p>`;
      return;
    }
    const routes = data.routes.filter((r) => r.target === name || r.checkedBy === name);
    panel.innerHTML = `<h2>${esc(name)}</h2><div class="kind">${esc(p.zone)}</div><p>${esc(p.description)}</p>
      ${routes.length ? `<h3>Routes</h3><ul>${routes.map((r) => `<li>${code(r.address)}${r.checkedBy === name ? ` <span class="to">checked here, then ${link(r.target)}</span>` : ''}</li>`).join('')}</ul>` : ''}
      <h3>Outside services</h3>${p.external.length ? `<p>${esc(outside(p.external))}</p>` : '<p class="none">none</p>'}`;
  }

  function overview() {
    const direct = new Map();
    for (const l of data.links.filter((x) => !x.convention)) {
      const key = `${l.from}\n${l.to}`;
      direct.set(key, [...(direct.get(key) ?? []), l.consumed]);
    }
    const everyEvent = [...new Set(data.links.filter((l) => l.convention === '*').map((l) => l.to))];
    const conventions = data.conventions.map(
      (c) => `<li>${link(c.collector)}: ${c.senders.length} services send it ${c.patterns.map(code).join(' ')}</li>`,
    );
    if (everyEvent.length) conventions.push(`<li>${everyEvent.map(link).join(', ')} <span class="to">(badge "all events")</span>: listens to every event</li>`);
    panel.innerHTML = `<h2>How it fits together</h2><div class="kind">${data.services.length} services, ${data.parts.length} other containers</div>
      <p>Requests come in through the proxy (blue). The gateways compose every service's GraphQL. Services talk through events on the message broker: each service taps its row's rail (pink) once.</p>
      <p><b>Click a service</b> to light up whom it sends events to and who sends to it; <b>click a route</b> in the proxy to see where it goes. Drag to move, wheel to zoom, Esc to go back here.</p>
      <h3>Direct event links</h3>${direct.size ? `<ul>${[...direct].map(([key, patterns]) => { const [f, t] = key.split('\n'); return `<li>${link(f)} → ${link(t)} <span class="to">${[...new Set(patterns)].map(code).join(' ')}</span></li>`; }).join('')}</ul>` : '<p class="none">none</p>'}
      <h3>Conventions (badges)</h3>${conventions.length ? `<ul>${conventions.join('')}</ul>` : '<p class="none">none</p>'}
      <p class="none">A badge named after a service: the box takes part in that service's convention. "own route": reached through the proxy directly, not only through a gateway.</p>
      <h3>Lines</h3>
      <div class="legend">
        <svg><line x1="0" y1="6" x2="28" y2="6" stroke="#5b8cff" stroke-width="2"/></svg><span>a request</span>
        <svg><line x1="0" y1="6" x2="28" y2="6" stroke="#5b8cff" stroke-width="2" stroke-dasharray="4 3"/></svg><span>checked by the forward-auth check first</span>
        <svg><line x1="0" y1="6" x2="28" y2="6" stroke="#ff5fa2" stroke-width="3" opacity=".55"/></svg><span>an event rail</span>
        <svg><line x1="0" y1="6" x2="28" y2="6" stroke="#ff5fa2" stroke-width="3"/></svg><span>the picked service's events</span>
      </div>
      <p class="none">↗ in a box: the outside services it talks to. The tables under the drawing list everything.</p>`;
  }

  // ---------- moving and zooming ----------

  let tx = 0;
  let ty = 0;
  let k = 1;
  let drag = null;
  let moved = false;
  const svg = document.getElementById('drawing');
  svg.removeAttribute('viewBox'); // the script places the drawing itself from here on
  const apply = () => view.setAttribute('transform', `translate(${tx} ${ty}) scale(${k})`);
  function fit() {
    const bb = view.getBBox();
    const pad = 24;
    k = Math.min((board.clientWidth - 2 * pad) / bb.width, (board.clientHeight - 2 * pad) / bb.height, 1.6);
    tx = (board.clientWidth - bb.width * k) / 2 - bb.x * k;
    ty = (board.clientHeight - bb.height * k) / 2 - bb.y * k;
    apply();
  }
  board.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const r = board.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const next = Math.min(4, Math.max(0.2, k * Math.exp(-e.deltaY * 0.0015)));
      tx = mx - (mx - tx) * (next / k);
      ty = my - (my - ty) * (next / k);
      k = next;
      apply();
    },
    { passive: false },
  );
  board.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX - tx, y: e.clientY - ty, startX: e.clientX, startY: e.clientY };
    moved = false;
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    // A few pixels of wobble still count as a click.
    if (!moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
    moved = true;
    board.classList.add('dragging');
    tx = e.clientX - drag.x;
    ty = e.clientY - drag.y;
    apply();
  });
  window.addEventListener('pointerup', () => {
    drag = null;
    board.classList.remove('dragging');
  });

  // ---------- wiring ----------

  view.querySelectorAll('.chip').forEach((g) =>
    g.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!moved) select(g.dataset.key);
    }),
  );
  view.querySelectorAll('.route-row').forEach((g) =>
    g.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!moved) selectRoute(Number(g.dataset.route));
    }),
  );
  board.addEventListener('click', () => {
    if (!moved) select(null);
  });
  board.addEventListener('dblclick', fit);
  panel.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (go) select(go.dataset.go);
  });
  document.getElementById('fit').addEventListener('click', fit);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') select(null);
  });
  window.addEventListener('resize', fit);

  fit();
  select(decodeURIComponent(location.hash.slice(1)) || null);
})();
