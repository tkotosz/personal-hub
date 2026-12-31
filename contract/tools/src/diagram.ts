// Draws the platform (platform.ts) as one self-contained HTML page: an inline SVG drawing, a side
// panel, and tables generated from the same data. No outside fonts, scripts or images.
//
// The layout is computed here, so the drawing is plain SVG. The page's own script
// (diagram-page.js, inlined) adds what needs a browser: picking a box or a route (it lights up
// its event partners or its target and fills the side panel), moving and zooming.
//
// Events are drawn as rails, not as a line per event pair: every row of services has a rail
// under it, each service taps its row's rail once, and the rails join the trunk to the message
// broker. Picking a service draws its links along the rails.

import { readFileSync } from 'node:fs';
import { overlaps } from './labels.ts';
import { outsideName, type Part, type Platform, type Route, type Service } from './platform.ts';

export type Box = { x: number; y: number; w: number; h: number };

/**
 * One service's published event type (or pattern) reaching another's binding. `convention` names
 * the collector whose convention the link belongs to (a service collecting one kind of event from
 * every service, like search), `*` for a service listening to every event; absent for a direct
 * link between two services.
 */
export type EventLink = { from: string; to: string; published: string; consumed: string; convention?: string };

/** A collector and the services sending it its kind of event (the collector itself not counted). */
export type Convention = { collector: string; patterns: string[]; senders: string[] };

export type Badge = { text: string; tone: string };

/** A pattern of wildcards only (`*.*.*`, `#`): its consumer listens to every event. */
export function isEveryEvent(pattern: string): boolean {
  return pattern.split('.').every((word) => word === '*' || word === '#');
}

/** A pattern starting with a wildcard (`*.searchDocument.updated`): one kind of event from every service. */
export function isCollecting(pattern: string): boolean {
  return !isEveryEvent(pattern) && /^[*#]\./.test(pattern);
}

/** Every link from a published type to a binding of another service, with its convention. */
export function eventLinks(services: Service[]): EventLink[] {
  const collected = new Map(services.map((s) => [s.name, s.consumes.filter(isCollecting)]));
  const sendsTo = (sender: Service, collector: string) => (collected.get(collector) ?? []).some((pattern) => sender.publishes.some((type) => overlaps(type, pattern)));
  const links: EventLink[] = [];
  for (const to of services) {
    for (const consumed of to.consumes) {
      for (const from of services) {
        if (from === to) continue;
        for (const published of from.publishes) {
          if (!overlaps(published, consumed)) continue;
          // A link belongs to a collector's convention when one end is the collector and the other
          // end sends it its kind of event (search's reindex requests go back to its senders).
          const convention = isEveryEvent(consumed) ? '*' : sendsTo(from, to.name) ? to.name : sendsTo(to, from.name) ? from.name : undefined;
          links.push({ from: from.name, to: to.name, published, consumed, ...(convention ? { convention } : {}) });
        }
      }
    }
  }
  return links;
}

/** The collectors, in the services' order, with their senders. */
export function conventions(services: Service[], links: EventLink[]): Convention[] {
  return services
    .filter((s) => s.consumes.some(isCollecting))
    .map((s) => ({
      collector: s.name,
      patterns: s.consumes.filter(isCollecting),
      senders: [...new Set(links.filter((l) => l.to === s.name && l.convention === s.name).map((l) => l.from))],
    }));
}

/** The badges on a service's box: the conventions it takes part in, listening to every event, its own route. */
export function badgesOf(service: Service, collectors: Convention[], routes: Route[]): Badge[] {
  const badges: Badge[] = [];
  collectors.forEach((c, i) => {
    if (c.collector === service.name || c.senders.includes(service.name)) badges.push({ text: c.collector, tone: `c${i % 3}` });
  });
  if (service.consumes.some(isEveryEvent)) badges.push({ text: 'all events', tone: 'all' });
  if (routes.some((r) => r.target === service.name)) badges.push({ text: 'own route', tone: 'route' });
  return badges;
}

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

/** Words wrapped into lines of at most `width` characters. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    if (line !== '' && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

/** About how many characters of 11px text fit in a box of this width. */
const charsIn = (width: number) => Math.floor((width - 18) / 5.6);

/** Text wrapped to fit a box, cut with `…` after `max` lines (the panel has the whole). */
export function fit(text: string, width: number, max: number): string[] {
  const lines = wrap(text, charsIn(width));
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = `${(kept[max - 1] ?? '').replace(/\s*\S*$/, '')} …`;
  return kept;
}

// ---------- layout, in board units ----------

const CALLERS = { x: 0, y: 92, w: 120, h: 50, step: 64 };
const PROXY = { x: 180, y: 60, w: 270, rowsTop: 62, row: 24 };
const DOORS = { x: 510, y: 60, w: 190, h: 66, gap: 10 };
const SERVICES = { x: 820, y: 60, w: 200, h: 132, gap: 22, cols: 5, railGap: 14, rowGap: 26, groupGap: 34 };
const INFRA = { h: 80 };
/** How far left of a box's right edge it taps its rail. */
const TAP = 22;
const ZONE_ORDER: Part['zone'][] = ['client', 'gateway', 'edge'];

type Line = [className: string, text: string];

export type Layout = {
  boxes: Map<string, Box>;
  /** a service's rail: the y of the rail under its row */
  rails: Map<string, number>;
  /** the routes in the order of the proxy's rows */
  routes: Route[];
  trunk: number;
  width: number;
  height: number;
  svg: string;
};

const path = (points: [number, number][]) => 'M' + points.map(([x, y]) => `${x} ${y}`).join(' L');

function chip(key: string, box: Box, title: string, color: string, kind: string, lines: Line[], badges: Badge[] = [], extra = ''): string {
  const { x, y, w, h } = box;
  const text = lines.map(([cls, t], i) => `<text class="${cls}" x="${x + 9}" y="${y + 37 + i * 15}">${escape(t)}</text>`).join('');
  let bx = x + 9;
  const badgeMarks = badges
    .map((b) => {
      const bw = Math.round(b.text.length * 5.6 + 12);
      const mark = `<g class="badge b-${b.tone}"><rect x="${bx}" y="${y + h - 24}" width="${bw}" height="16" rx="8"/><text x="${bx + 6}" y="${y + h - 12.5}">${escape(b.text)}</text></g>`;
      bx += bw + 5;
      return mark;
    })
    .join('');
  return (
    `<g class="chip" data-key="${escape(key)}"><rect class="body" x="${x}" y="${y}" width="${w}" height="${h}" rx="7"/>` +
    `<path class="bar ${color}" d="M${x} ${y + 7} a7 7 0 0 1 7 -7 h${w - 14} a7 7 0 0 1 7 7 v15 h${-w} z"/>` +
    `<text class="t-name" x="${x + 9}" y="${y + 15}">${escape(title)}</text>` +
    (kind ? `<text class="t-kind" x="${x + w - 9}" y="${y + 15}" text-anchor="end">${escape(kind)}</text>` : '') +
    text +
    badgeMarks +
    extra +
    '</g>'
  );
}

const outsideLine = (ids: string[], width: number): Line[] => (ids.length > 0 ? [['t-out', `↗ ${fit(ids.map(outsideName).join(', '), width - 12, 1)[0] ?? ''}`]] : []);

/** Where everything goes, and the SVG drawing it. */
export function layout(platform: Platform): Layout {
  const out: string[] = [];
  const boxes = new Map<string, Box>();
  const links = eventLinks(platform.services);
  const collectors = conventions(platform.services, links);

  // Callers to the proxy.
  const callers: [string, string][] = [
    ['Browser', 'the admin app'],
    ['Phone', 'the admin app, installed'],
    ['Agents', 'Claude, ChatGPT, Gemini, Muse (MCP)'],
  ];
  callers.forEach(([name, description], i) => {
    const box = { x: CALLERS.x, y: CALLERS.y + i * CALLERS.step, w: CALLERS.w, h: CALLERS.h };
    out.push(chip(`caller:${name}`, box, name, 'client', '', [['t-desc', description]]));
    const y = box.y + box.h / 2;
    out.push(`<path class="wire w-req" d="${path([[box.x + box.w, y], [PROXY.x, y]])}" marker-end="url(#arrow)"/>`);
    out.push(`<text class="t-wire" x="${(box.x + box.w + PROXY.x) / 2}" y="${y - 5}" text-anchor="middle">HTTPS</text>`);
  });

  // What sits behind the proxy: the admin app, the gateways, the other edge parts (doors).
  const proxy = platform.parts.find((p) => p.name === 'proxy');
  const doors = platform.parts
    .filter((p) => p !== proxy && ZONE_ORDER.includes(p.zone))
    .sort((a, b) => ZONE_ORDER.indexOf(a.zone) - ZONE_ORDER.indexOf(b.zone) || a.name.localeCompare(b.name));
  doors.forEach((part, i) => {
    const box = { x: DOORS.x, y: DOORS.y + i * (DOORS.h + DOORS.gap), w: DOORS.w, h: DOORS.h };
    boxes.set(part.name, box);
    const lines: Line[] = [...fit(part.description, DOORS.w, part.external.length > 0 ? 1 : 2).map((t): Line => ['t-desc', t]), ...outsideLine(part.external, DOORS.w)];
    out.push(chip(part.name, box, part.name, part.zone, part.zone, lines));
  });

  // The proxy, its routes as rows, ordered by the door they go to; routes to a service come last.
  const doorIndex = (r: Route) => doors.findIndex((d) => d.name === (r.checkedBy ?? r.target));
  const routes = [...platform.routes].sort((a, b) => {
    const da = doorIndex(a) < 0 ? doors.length : doorIndex(a);
    const db = doorIndex(b) < 0 ? doors.length : doorIndex(b);
    return da - db || a.address.localeCompare(b.address);
  });
  const proxyBox = { x: PROXY.x, y: PROXY.y, w: PROXY.w, h: PROXY.rowsTop + routes.length * PROXY.row + 10 };
  boxes.set('proxy', proxyBox);
  const rows = routes
    .map((route, i) => {
      const y = PROXY.y + PROXY.rowsTop + i * PROXY.row;
      const door = doorIndex(route);
      const goesTo = route.checkedBy ? `${route.checkedBy} → ${route.target}` : door >= 0 ? '' : `→ ${route.target}`;
      let wire = '';
      if (door >= 0) {
        const doorBox = boxes.get(doors[door]?.name ?? '');
        if (doorBox) {
          const from = y + PROXY.row / 2 - 1;
          const to = doorBox.y + doorBox.h / 2;
          // Each row turns at its own x, so the wires never run along each other.
          const turn = PROXY.x + PROXY.w + 12 + (routes.length - i) * 5;
          wire = `<path class="wire ${route.checkedBy ? 'w-check' : 'w-req'}" data-route="${i}" d="${path([[PROXY.x + PROXY.w, from], [turn, from], [turn, to], [doorBox.x, to]])}" marker-end="url(#arrow)"/>`;
        }
      }
      return (
        `<g class="route-row" data-route="${i}"><rect x="${PROXY.x + 4}" y="${y - 2}" width="${PROXY.w - 8}" height="${PROXY.row - 2}" rx="4"/>` +
        `<text class="t-route" x="${PROXY.x + 10}" y="${y + 14}">${escape(route.address)}</text>` +
        `<text class="t-route-to" x="${PROXY.x + PROXY.w - 10}" y="${y + 14}" text-anchor="end">${escape(goesTo)}</text></g>${wire}`
      );
    })
    .join('');
  const proxyLines: Line[] = proxy ? [['t-desc', proxy.description], ...outsideLine(proxy.external, PROXY.w)] : [];
  // The rows go after the chip, so a click on a row picks the route, not the proxy.
  out.push(chip('proxy', proxyBox, 'proxy', 'edge', 'edge', proxyLines) + rows);

  // Services: platform services, then apps, in rows, each row with its rail under it.
  const rails = new Map<string, number>();
  const railYs: number[] = [];
  let y = SERVICES.y;
  const groups: [string, Service[], string][] = [
    ['Platform services', platform.services.filter((s) => s.platform), 'platform'],
    ['Apps', platform.services.filter((s) => !s.platform), 'app'],
  ];
  for (const [title, list, kind] of groups) {
    if (list.length === 0) continue;
    out.push(`<text class="t-group" x="${SERVICES.x}" y="${y - 12}">${escape(title)}</text>`);
    for (let i = 0; i < list.length; i += SERVICES.cols) {
      const railY = y + SERVICES.h + SERVICES.railGap;
      list.slice(i, i + SERVICES.cols).forEach((service, j) => {
        const box = { x: SERVICES.x + j * (SERVICES.w + SERVICES.gap), y, w: SERVICES.w, h: SERVICES.h };
        boxes.set(service.name, box);
        rails.set(service.name, railY);
        const apis = [service.admin ? 'admin API' : '', service.public ? 'public API' : '', service.tools.length > 0 ? 'tools' : ''].filter((t) => t !== '').join(' · ');
        // Two description lines, blank ones too, so the APIs line sits at the same height in every box.
        const description = [...fit(service.description, SERVICES.w, 2), '', ''].slice(0, 2);
        const lines: Line[] = [...description.map((t): Line => ['t-desc', t]), ['t-api', apis], ...outsideLine(service.external, SERVICES.w)];
        const tapX = box.x + box.w - TAP;
        const tap = `<path class="w-tap" d="${path([[tapX, box.y + box.h], [tapX, railY]])}"/><circle class="dot" cx="${tapX}" cy="${railY}" r="3"/>`;
        out.push(chip(service.name, box, service.name, kind, kind === 'platform' ? 'platform service' : 'app', lines, badgesOf(service, collectors, platform.routes), tap));
      });
      railYs.push(railY);
      y = railY + SERVICES.rowGap;
    }
    y += SERVICES.groupGap;
  }
  const right = SERVICES.x + SERVICES.cols * (SERVICES.w + SERVICES.gap) - SERVICES.gap;
  const trunk = right + 30;
  for (const railY of railYs) out.push(`<path class="w-rail" d="${path([[SERVICES.x, railY], [trunk, railY]])}"/>`);

  // The gateways into the services: one rail along the services' left edge.
  const rail = SERVICES.x - 30;
  const lastRail = railYs[railYs.length - 1] ?? SERVICES.y + SERVICES.h;
  out.push(`<path class="wire w-req" d="${path([[rail, SERVICES.y - 4], [rail, lastRail - 26]])}"/>`);
  out.push(`<text class="t-wire" x="${rail - 6}" y="${lastRail - 20}" text-anchor="end">GraphQL of every service</text>`);
  for (const part of doors.filter((p) => p.zone === 'gateway')) {
    const box = boxes.get(part.name);
    if (!box) continue;
    const gy = box.y + box.h / 2;
    const label = part.name.includes('public') ? 'public APIs' : part.name.includes('mcp') ? 'tools' : 'admin APIs';
    out.push(`<path class="wire w-req" d="${path([[box.x + box.w, gy], [rail, gy]])}" marker-end="url(#arrow)"/>`);
    out.push(`<text class="t-wire" x="${box.x + box.w + 8}" y="${gy - 5}">${label}</text>`);
  }

  // Infrastructure under the services; the message broker at the trunk's end.
  const infra = platform.parts.filter((p) => p.zone === 'infrastructure');
  const brokerPart = infra.find((p) => p.name === 'message-broker');
  const others = infra.filter((p) => p !== brokerPart);
  const infraY = y + 8;
  if (infra.length > 0) out.push(`<text class="t-group" x="${SERVICES.x}" y="${infraY - 12}">Infrastructure</text>`);
  const perRow = brokerPart ? SERVICES.cols - 1 : SERVICES.cols;
  const infraRows = Math.max(1, Math.ceil(others.length / perRow));
  others.forEach((part, i) => {
    const box = { x: SERVICES.x + (i % perRow) * (SERVICES.w + SERVICES.gap), y: infraY + Math.floor(i / perRow) * (INFRA.h + SERVICES.gap), w: SERVICES.w, h: INFRA.h };
    boxes.set(part.name, box);
    out.push(chip(part.name, box, part.name, 'infrastructure', '', [...fit(part.description, SERVICES.w, 2).map((t): Line => ['t-desc', t]), ...outsideLine(part.external, SERVICES.w)]));
  });
  let bottom = infra.length > 0 ? infraY + infraRows * (INFRA.h + SERVICES.gap) - SERVICES.gap : y;
  const firstRail = railYs[0];
  if (brokerPart && firstRail !== undefined) {
    const box = { x: right - SERVICES.w, y: infraY, w: SERVICES.w, h: INFRA.h };
    boxes.set(brokerPart.name, box);
    out.push(chip(brokerPart.name, box, brokerPart.name, 'infrastructure', '', [...fit(brokerPart.description, SERVICES.w, 2).map((t): Line => ['t-desc', t]), ...outsideLine(brokerPart.external, SERVICES.w)]));
    out.push(`<path class="w-rail" d="${path([[trunk, firstRail], [trunk, box.y + 40], [box.x + box.w, box.y + 40]])}"/>`);
    out.push(`<text class="t-wire" x="${trunk + 6}" y="${firstRail + 14}" transform="rotate(90 ${trunk + 6} ${firstRail + 14})">events (CloudEvents) through the message broker</text>`);
    bottom = Math.max(bottom, box.y + box.h);
  }

  const proxyBottom = proxyBox.y + proxyBox.h;
  const width = trunk + 24;
  const height = Math.max(bottom, proxyBottom) + 24;
  const claim = `${platform.services.length} services behind one proxy, with their gateways, event rails and infrastructure`;
  const svg =
    `<svg id="drawing" role="img" aria-label="${escape(claim)}" viewBox="-10 0 ${width + 10} ${height}">` +
    '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="m-req"/></marker>' +
    '<marker id="arrow-event" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="m-event"/></marker></defs>' +
    `<g id="view">${out.join('')}<g id="overlay"></g></g></svg>`;
  return { boxes, rails, routes, trunk, width, height, svg };
}

function table(headers: string[], rows: string[][]): string {
  if (rows.length === 0) return '<p class="lead">None.</p>';
  return `<div class="scroll"><table class="stack"><thead><tr>${headers.map((h) => `<th>${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell, i) => `<td data-l="${escape(headers[i] ?? '')}">${escape(cell)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}

/** JSON safe inside a <script> element: no `<`, so no `</script>` can end it early. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

const PAGE_SCRIPT = readFileSync(new URL('./diagram-page.js', import.meta.url), 'utf8');

/** The whole page. `source` says where the data came from, `generatedAt` when. */
export function page(platform: Platform, source: string, generatedAt: string): string {
  const drawn = layout(platform);
  const links = eventLinks(platform.services);
  const outsideIds = new Set([...platform.parts, ...platform.services].flatMap((x) => x.external));
  // What the page's script needs: the platform, the links, and where the drawing put things.
  const data = {
    services: platform.services,
    parts: platform.parts,
    routes: drawn.routes,
    links,
    conventions: conventions(platform.services, links),
    outside: Object.fromEntries([...outsideIds].map((id) => [id, outsideName(id)])),
    boxes: Object.fromEntries(drawn.boxes),
    rails: Object.fromEntries(drawn.rails),
    trunk: drawn.trunk,
    tap: TAP,
  };

  const services = table(
    ['Service', 'Kind', 'APIs and tools', 'Files', 'Publishes', 'Consumes', 'Outside services'],
    platform.services.map((s) => [
      s.name,
      s.platform ? 'platform service' : 'app',
      [s.admin ? 'admin' : '', s.public ? 'public' : '', s.tools.length > 0 ? `tools: ${s.tools.join(', ')}` : ''].filter((t) => t !== '').join(', '),
      [...s.reads.map((f) => `reads ${f}`), ...s.writes.map((f) => `writes ${f}`)].join(', '),
      s.publishes.join(', '),
      s.consumes.join(', '),
      s.external.map(outsideName).join(', '),
    ]),
  );
  const routes = table(
    ['Address', 'Goes to', 'Checked first by'],
    platform.routes.map((r) => [r.address, r.target, r.checkedBy ?? '']),
  );
  const outside = new Map<string, string[]>();
  for (const s of platform.services) for (const id of s.external) outside.set(id, [...(outside.get(id) ?? []), s.name]);
  for (const p of platform.parts) for (const id of p.external) outside.set(id, [...(outside.get(id) ?? []), p.name]);
  const outsideTable = table(['Outside service', 'Used by'], [...outside].map(([id, by]) => [outsideName(id), by.join(', ')]));
  const problems = platform.problems.length > 0 ? `<section class="band warn"><div class="wrap"><h2>Labels the drawing could not use</h2><ul>${platform.problems.map((p) => `<li>${escape(p)}</li>`).join('')}</ul></div></section>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Personal hub overview</title>
<style>
:root{color-scheme:dark;--bg:#17191e;--grid:#21242b;--chip:#22252d;--chip-line:#3a3f4b;--ink:#e6e9f0;--muted:#9aa1b0;--faint:#6b7280;--blue:#5b8cff;--pink:#ff5fa2;--panel:#1d2026;--rule:#2f343e;--mono:ui-monospace,"Lilex",monospace}
*{box-sizing:border-box;min-width:0}
html,body{margin:0;background:var(--bg);color:var(--ink);font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;padding:10px 18px;border-bottom:1px solid #2a2e37}
header h1{margin:0;font-size:15px}
header .sub{color:var(--muted);font-size:12px;flex:1}
header button{background:#262a33;color:var(--ink);border:1px solid #3a3f4b;border-radius:6px;padding:3px 10px;font:inherit;cursor:pointer}
.stage{display:grid;grid-template-columns:1fr 360px;height:calc(100vh - 46px);min-height:560px}
#board{position:relative;overflow:hidden;cursor:grab;touch-action:none;background-color:var(--bg);background-image:linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,var(--grid) 1px,transparent 1px);background-size:24px 24px}
#board.dragging{cursor:grabbing}
#board svg{display:block;width:100%;height:100%;user-select:none}
.chip .body{fill:var(--chip);stroke:var(--chip-line);stroke-width:1}
.chip{cursor:pointer;transition:opacity .15s}
.chip:hover .body{stroke:#8a93a6}
.chip.selected .body{stroke:#fff;stroke-width:2}
.chip.partner .body{stroke:var(--pink);stroke-width:2}
.chip.target .body{stroke:var(--blue);stroke-width:2}
.dim .chip:not(.selected):not(.partner):not(.target){opacity:.32}
.dim .wire:not(.lit){opacity:.25}
.bar.platform{fill:#3559c7}.bar.app{fill:#6b44c4}.bar.gateway{fill:#1f8a80}.bar.edge{fill:#4a5263}.bar.infrastructure{fill:#3a3f4b}.bar.client{fill:#8a6a2a}
svg text{fill:var(--ink)}
.t-name{font:600 12px system-ui,sans-serif}
.t-kind{font:10px system-ui,sans-serif;fill:rgba(255,255,255,.75)}
.t-desc{font:11px system-ui,sans-serif;fill:var(--muted)}
.t-api{font:11px system-ui,sans-serif;fill:var(--blue)}
.t-out{font:11px system-ui,sans-serif;fill:var(--faint)}
.t-group{font:600 11px system-ui,sans-serif;fill:var(--faint);letter-spacing:.06em;text-transform:uppercase}
.t-wire{font:10px var(--mono);fill:var(--muted)}
.t-route{font:11px var(--mono)}
.t-route-to{font:11px system-ui,sans-serif;fill:var(--muted)}
.badge rect{stroke-width:1}.badge text{font:10px system-ui,sans-serif}
.b-c0 rect{fill:#173b35;stroke:#2bb3a3}.b-c0 text{fill:#7fe0d3}
.b-c1 rect{fill:#3b2f14;stroke:#e0a040}.b-c1 text{fill:#f2c879}
.b-c2 rect{fill:#1f3314;stroke:#7cc04a}.b-c2 text{fill:#b6e08f}
.b-all rect{fill:#3b1830;stroke:var(--pink)}.b-all text{fill:#ff9cc7}
.b-route rect{fill:#182a4d;stroke:var(--blue)}.b-route text{fill:#a9c2ff}
.wire{fill:none;stroke-width:1.5;transition:opacity .15s}
.w-req{stroke:var(--blue)}
.w-check{stroke:var(--blue);stroke-dasharray:4 3}
.w-rail{fill:none;stroke:var(--pink);stroke-width:2.5;opacity:.55}
.w-tap{fill:none;stroke:var(--pink);stroke-width:1.5;opacity:.55}
.w-event{stroke:var(--pink);stroke-width:2.5}
.dot{fill:var(--pink);opacity:.7}
.m-req{fill:var(--blue)}.m-event{fill:var(--pink)}
.route-row{cursor:pointer}
.route-row rect{fill:transparent}
.route-row:hover rect{fill:#2c313c}
.route-row.selected rect{fill:#2a3550}
aside{background:var(--panel);border-left:1px solid #2a2e37;overflow-y:auto;padding:16px 18px 40px}
aside h2{margin:0 0 2px;font-size:17px}
aside .kind{color:var(--muted);font-size:12px;margin-bottom:10px}
aside h3{margin:16px 0 4px;font-size:11px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--faint)}
aside ul{margin:0;padding:0;list-style:none}
aside li{margin:3px 0}
aside code,.band code{font:12px var(--mono);background:#2a2e37;padding:1px 5px;border-radius:4px}
aside .to{color:var(--muted)}
aside a{color:var(--blue);cursor:pointer;text-decoration:none}
aside a:hover{text-decoration:underline}
aside p{margin:6px 0;color:#c9ceda}
aside .none{color:var(--faint)}
.legend{display:grid;grid-template-columns:28px 1fr;gap:4px 8px;align-items:center;color:#c9ceda}
.legend svg{width:28px;height:12px}
.band{padding:28px max(4vw,16px);border-top:1px solid #2a2e37}
.wrap{max-width:1520px;margin:0 auto}
.band h2{font-size:18px;margin:0 0 12px}
.scroll{overflow-x:auto}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr));gap:clamp(20px,3vw,48px)}
.lead{color:var(--muted);margin:0 0 16px}
table{border-collapse:collapse;width:100%;font-size:13px}
th{text-align:left;font-weight:600;border-bottom:2px solid var(--muted);padding:8px 10px 6px 0}
td{border-bottom:1px solid var(--rule);padding:7px 10px 7px 0;vertical-align:top}
.warn{background:#2a2218}
@media(max-width:900px){.stage{grid-template-columns:1fr;height:auto;min-height:0}#board{height:70vh}aside{border-left:0;border-top:1px solid #2a2e37}}
@media(max-width:600px){.stack thead{display:none}.stack tr{display:grid;padding-block:10px;border-bottom:1px solid var(--rule)}.stack td{display:flex;justify-content:space-between;gap:12px;border:0;padding:3px 0}.stack td::before{content:attr(data-l);color:var(--muted);flex:none}}
</style>
</head>
<body>
<header>
<h1>personal-hub, as it runs</h1>
<span class="sub">${escape(`${platform.services.length} services behind one proxy · drawn by bin/diagram from the containers' labels (${source}), ${generatedAt}`)}</span>
<button id="fit" type="button" title="Fit the drawing to the window (or double-click the board)">Fit</button>
</header>
<div class="stage">
<div id="board">${drawn.svg}</div>
<aside id="panel"></aside>
</div>
${problems}
<section class="band"><div class="wrap">
<h2>Services</h2>
${services}
</div></section>
<section class="band"><div class="wrap cols">
<div><h2>Routes</h2>${routes}</div>
<div><h2>Outside services</h2>${outsideTable}</div>
</div></section>
<script type="application/json" id="platform-data">${scriptJson(data)}</script>
<script>
${PAGE_SCRIPT}
</script>
</body>
</html>
`;
}
