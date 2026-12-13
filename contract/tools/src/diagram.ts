// Draws the platform (platform.ts) as one self-contained HTML page: an inline SVG drawing and
// tables generated from the same data. No outside fonts, scripts or images.

import { overlaps } from './labels.ts';
import { outsideName, type Part, type Platform, type Service } from './platform.ts';

type Box = { x: number; y: number; w: number; h: number };

const COLUMN = {
  callers: { x: 24, w: 130 },
  proxy: { x: 224, w: 150 },
  front: { x: 590, w: 220 },
  platform: { x: 930, w: 240 },
  apps: { x: 1250, w: 240 },
  outside: { x: 1570, w: 190 },
};
const WIDTH = 1780;
/** About how many characters of 12.5px text fit in a box of this width. */
const charsIn = (width: number) => Math.floor((width - 24) / 6.6);
const TOP = 132;
const GAP = 18;
const LINE = 16;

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

function serviceLines(service: Service): { text: string; kind: 'name' | 'desc' | 'tag' | 'small' }[] {
  const apis = [service.admin ? 'admin API' : '', service.public ? 'public API' : '', service.tools.length > 0 ? `tools (${service.tools.join(', ')})` : ''].filter((t) => t !== '');
  const runs = [service.worker ? 'worker' : '', service.migrate ? 'migrations' : ''].filter((t) => t !== '');
  return [
    { text: service.name, kind: 'name' },
    ...wrap(service.description, charsIn(COLUMN.platform.w)).map((text) => ({ text, kind: 'desc' as const })),
    ...(apis.length > 0 ? [{ text: apis.join(' · '), kind: 'tag' as const }] : []),
    ...(runs.length > 0 ? [{ text: `with ${runs.join(' and ')}`, kind: 'small' as const }] : []),
    ...service.publishes.map((type) => ({ text: `publishes ${type}`, kind: 'small' as const })),
    ...service.consumes.map((pattern) => ({ text: `consumes ${pattern}`, kind: 'small' as const })),
  ];
}

function partLines(part: Part, width = COLUMN.front.w): { text: string; kind: 'name' | 'desc' | 'tag' | 'small' }[] {
  return [{ text: part.name, kind: 'name' }, ...wrap(part.description, charsIn(width)).map((text) => ({ text, kind: 'desc' as const }))];
}

function heightOf(lines: unknown[]): number {
  return 18 + lines.length * LINE + 8;
}

function drawBox(box: Box, lines: { text: string; kind: string }[], className = 'box'): string {
  const text = lines
    .map((line, i) => `<text x="${box.x + 12}" y="${box.y + 24 + i * LINE}" class="${line.kind}">${escape(line.text)}</text>`)
    .join('');
  return `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="8" class="${className}"/>${text}`;
}

/** A labelled arrow along a path of points; the label sits at the given point. */
function arrow(points: [number, number][], label: string | string[], at: [number, number], className = 'ln', anchor = 'middle'): string {
  const d = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ');
  const labels = (Array.isArray(label) ? label : [label]).filter((l) => l !== '');
  const text = labels.map((l, i) => `<text x="${at[0]}" y="${at[1] + i * 14}" text-anchor="${anchor}" class="al">${escape(l)}</text>`).join('');
  return `<path d="${d}" class="${className}" marker-end="url(#arrow)"/>${text}`;
}

function curve(from: [number, number], to: [number, number], label: string, className: string, bend = 0): string {
  const midX = (from[0] + to[0]) / 2 + bend;
  const midY = (from[1] + to[1]) / 2;
  const d = `M${from[0]} ${from[1]} C${midX} ${from[1]} ${midX} ${to[1]} ${to[0]} ${to[1]}`;
  return `<path d="${d}" class="${className}" marker-end="url(#arrow)"/><text x="${midX}" y="${midY - 6}" text-anchor="middle" class="al">${escape(label)}</text>`;
}

/** Boxes stacked from `top` in a column. */
function stack<T>(items: T[], column: { x: number; w: number }, top: number, lines: (item: T) => unknown[]): Map<T, Box> {
  const boxes = new Map<T, Box>();
  let y = top;
  for (const item of items) {
    const h = heightOf(lines(item));
    boxes.set(item, { x: column.x, y, w: column.w, h });
    y += h + GAP;
  }
  return boxes;
}

function bottom(boxes: Iterable<Box>, fallback: number): number {
  return Math.max(fallback, ...[...boxes].map((b) => b.y + b.h));
}

const right = (b: Box): [number, number] => [b.x + b.w, b.y + b.h / 2];
const left = (b: Box): [number, number] => [b.x, b.y + b.h / 2];

/** The drawing: callers, proxy, what sits behind it, services, infrastructure, outside services. */
export function drawing(platform: Platform): string {
  const zone = (z: Part['zone']) => platform.parts.filter((p) => p.zone === z);
  const proxyPart = zone('edge').find((p) => p.name === 'proxy');
  const front = [...zone('edge').filter((p) => p !== proxyPart), ...zone('client'), ...zone('gateway')];
  const frontBoxes = stack(front, COLUMN.front, TOP, partLines);
  const platformServices = platform.services.filter((s) => s.platform);
  const apps = platform.services.filter((s) => !s.platform);
  const serviceBoxes = new Map<Service, Box>([
    ...stack(platformServices, COLUMN.platform, TOP, serviceLines),
    ...stack(apps, COLUMN.apps, TOP, serviceLines),
  ]);
  const upper = bottom([...frontBoxes.values(), ...serviceBoxes.values()], TOP + 120);
  const proxyLines = proxyPart ? partLines(proxyPart, COLUMN.proxy.w) : [{ text: 'proxy', kind: 'name' as const }];
  const proxyBox: Box = { x: COLUMN.proxy.x, y: TOP, w: COLUMN.proxy.w, h: Math.max(heightOf(proxyLines), upper - TOP) };
  const callers = ['Browser', 'Phone', 'Claude'];
  const callerBoxes = stack(callers, COLUMN.callers, TOP, () => [1, 2]);

  // Infrastructure: a band under everything, filled from the right so the database and the
  // broker sit under the services, wrapping to a new row.
  const infra = zone('infrastructure');
  const last = (name: string) => (name === 'message-broker' ? 2 : name === 'database' ? 1 : 0);
  const ordered = [...infra].sort((a, b) => last(b.name) - last(a.name));
  const infraBoxes = new Map<Part, Box>();
  const infraTop = upper + 90;
  const bandRight = COLUMN.apps.x + COLUMN.apps.w;
  const infraWidth = 210;
  let x = bandRight - infraWidth;
  let y = infraTop;
  let rowHeight = 0;
  for (const part of ordered) {
    const h = heightOf(partLines(part, infraWidth));
    if (x < COLUMN.front.x) {
      x = bandRight - infraWidth;
      y += rowHeight + GAP;
      rowHeight = 0;
    }
    infraBoxes.set(part, { x, y, w: infraWidth, h });
    x -= infraWidth + 24;
    rowHeight = Math.max(rowHeight, h);
  }
  const infraBottom = bottom(infraBoxes.values(), infraTop);

  // Outside services, in the order first named.
  const users = new Map<string, Box[]>();
  for (const [part, box] of [...frontBoxes, ...infraBoxes]) for (const id of part.external) users.set(id, [...(users.get(id) ?? []), box]);
  if (proxyPart) for (const id of proxyPart.external) users.set(id, [...(users.get(id) ?? []), proxyBox]);
  for (const [service, box] of serviceBoxes) for (const id of service.external) users.set(id, [...(users.get(id) ?? []), box]);
  const outsideBoxes = stack([...users.keys()], COLUMN.outside, TOP, () => [1]);

  const height = Math.max(infraBottom, bottom(outsideBoxes.values(), 0)) + 40;
  const out: string[] = [];

  // Zones.
  const zoneRect = (label: string, x0: number, x1: number, y0: number, y1: number, className = 'zone') =>
    out.push(`<rect x="${x0 - 12}" y="${y0 - 34}" width="${x1 - x0 + 24}" height="${y1 - y0 + 46}" rx="12" class="${className}"/><text x="${x0}" y="${y0 - 14}" class="zl">${escape(label)}</text>`);
  zoneRect('Behind the proxy', COLUMN.front.x, COLUMN.front.x + COLUMN.front.w, TOP, bottom(frontBoxes.values(), TOP + 40));
  zoneRect('Platform services', COLUMN.platform.x, COLUMN.platform.x + COLUMN.platform.w, TOP, bottom(stack(platformServices, COLUMN.platform, TOP, serviceLines).values(), TOP + 40), 'zone svc');
  zoneRect('Apps', COLUMN.apps.x, COLUMN.apps.x + COLUMN.apps.w, TOP, bottom(stack(apps, COLUMN.apps, TOP, serviceLines).values(), TOP + 40), 'zone svc');
  if (infra.length > 0) zoneRect('Infrastructure', COLUMN.front.x, COLUMN.apps.x + COLUMN.apps.w, infraTop, infraBottom);
  if (users.size > 0) zoneRect('Outside services', COLUMN.outside.x, COLUMN.outside.x + COLUMN.outside.w, TOP, bottom(outsideBoxes.values(), TOP));

  // Boxes.
  for (const [caller, box] of callerBoxes) out.push(drawBox(box, [{ text: caller, kind: 'name' }], 'actor'));
  out.push(drawBox(proxyBox, proxyLines, 'box hot'));
  for (const [part, box] of frontBoxes) out.push(drawBox(box, partLines(part)));
  for (const [part, box] of infraBoxes) out.push(drawBox(box, partLines(part, infraWidth)));
  for (const [service, box] of serviceBoxes) out.push(drawBox(box, serviceLines(service), 'box service'));
  for (const [id, box] of outsideBoxes) out.push(drawBox(box, [{ text: outsideName(id), kind: 'name' }], 'outside'));

  // Callers to the proxy.
  for (const [, box] of callerBoxes) out.push(arrow([right(box), [proxyBox.x, right(box)[1]]], 'HTTPS', [(right(box)[0] + proxyBox.x) / 2, right(box)[1] - 6], 'req'));

  // The proxy's routes: to what sits behind it straight across, to services over the top lane,
  // to infrastructure over the lower lane.
  const targetBox = (name: string): Box | undefined =>
    [...frontBoxes].find(([p]) => p.name === name)?.[1] ??
    [...infraBoxes].find(([p]) => p.name === name)?.[1] ??
    [...serviceBoxes].find(([s]) => s.name === name || `${s.name}` === name)?.[1];
  const byTarget = new Map<string, string[]>();
  for (const route of platform.routes) byTarget.set(route.target, [...(byTarget.get(route.target) ?? []), route.address + (route.checkedBy ? ` (${route.checkedBy} first)` : '')]);
  let lane = 0;
  for (const [target, addresses] of byTarget) {
    const box = targetBox(target);
    if (box === undefined) continue;
    if (box.x === COLUMN.front.x && box.y < infraTop) {
      const y0 = box.y + box.h / 2;
      out.push(arrow([[proxyBox.x + proxyBox.w, y0], [box.x, y0]], addresses, [proxyBox.x + proxyBox.w + 10, y0 - 6 - (addresses.length - 1) * 14], 'req', 'start'));
    } else if (box.y < infraTop) {
      // Over the top lane, down beside the box's column, into its left side near the top.
      const laneY = 34 + lane * 30;
      const downX = box.x - 16 - lane * 6;
      lane++;
      const startX = proxyBox.x + proxyBox.w / 2;
      out.push(arrow([[startX, proxyBox.y], [startX, laneY], [downX, laneY], [downX, box.y + 16], [box.x, box.y + 16]], addresses.join(' · '), [(startX + downX) / 2, laneY - 6], 'req'));
    } else {
      const laneY = infraTop - 52;
      const startX = proxyBox.x + proxyBox.w / 2;
      const endX = box.x + box.w / 2;
      out.push(arrow([[startX, proxyBox.y + proxyBox.h], [startX, laneY], [endX, laneY], [endX, box.y]], addresses.join(' · '), [startX + 10, laneY - 6], 'req', 'start'));
    }
  }
  // The forward-auth checks: the proxy asks the checker first.
  for (const checker of new Set(platform.routes.map((r) => r.checkedBy).filter((c): c is string => c !== undefined))) {
    const box = targetBox(checker);
    if (box === undefined || byTarget.has(checker)) continue;
    const y0 = box.y + box.h / 2;
    out.push(arrow([[proxyBox.x + proxyBox.w, y0], [box.x, y0]], 'asks first', [(proxyBox.x + proxyBox.w + box.x) / 2, y0 - 6], 'dash'));
  }

  // Gateways to the services: which subgraphs each one composes.
  const servicesLeft = COLUMN.platform.x - 12;
  for (const [part, box] of frontBoxes) {
    if (part.zone !== 'gateway') continue;
    const label = part.name.includes('public') ? 'public APIs' : part.name.includes('mcp') ? 'tools' : 'admin APIs';
    out.push(arrow([right(box), [servicesLeft, right(box)[1]]], label, [right(box)[0] + 8, right(box)[1] - 6], 'ln', 'start'));
  }

  // Services to files (their folders) and to each other (events).
  const files = [...serviceBoxes].find(([s]) => s.name === 'files')?.[1];
  for (const [service, box] of serviceBoxes) {
    if (files === undefined || service.name === 'files') continue;
    const grants = [...service.reads.map((f) => `reads ${f}`), ...service.writes.map((f) => `writes ${f}`)];
    if (grants.length === 0) continue;
    if (box.x === files.x) {
      out.push(curve(right(box), [files.x + files.w, files.y + files.h - 14], grants.join(', '), 'ln', 50));
      continue;
    }
    const from: [number, number] = box.x > files.x ? left(box) : right(box);
    const to: [number, number] = box.x > files.x ? right(files) : left(files);
    out.push(curve(from, to, grants.join(', '), 'ln'));
  }
  for (const [consumer, to] of serviceBoxes) {
    for (const pattern of consumer.consumes) {
      for (const [publisher, from] of serviceBoxes) {
        if (publisher === consumer || !publisher.publishes.some((type) => overlaps(type, pattern))) continue;
        const sameColumn = from.x === to.x;
        out.push(
          sameColumn
            ? curve(right(from), right(to), pattern, 'ev', 70)
            : curve(from.x < to.x ? right(from) : left(from), from.x < to.x ? left(to) : right(to), pattern, 'ev'),
        );
      }
    }
  }

  // Every service to the database and the broker, once for all of them.
  const database = [...infraBoxes].find(([p]) => p.name === 'database')?.[1];
  const broker = [...infraBoxes].find(([p]) => p.name === 'message-broker')?.[1];
  const servicesBottom = upper + 12;
  if (database) out.push(arrow([[database.x + database.w / 2, servicesBottom], [database.x + database.w / 2, database.y]], 'each service: its own database', [database.x + database.w / 2 + 8, servicesBottom + 22], 'ln', 'start'));
  if (broker) out.push(arrow([[broker.x + broker.w / 2, servicesBottom], [broker.x + broker.w / 2, broker.y]], 'events (CloudEvents)', [broker.x + broker.w / 2 + 8, servicesBottom + 22], 'ln', 'start'));

  // Outside services.
  for (const [id, sources] of users) {
    const target = outsideBoxes.get(id);
    if (target === undefined) continue;
    for (const source of sources) out.push(`<path d="M${source.x + source.w} ${source.y + source.h / 2} C${(source.x + source.w + target.x) / 2} ${source.y + source.h / 2} ${(source.x + source.w + target.x) / 2} ${target.y + target.h / 2} ${target.x} ${target.y + target.h / 2}" class="out" marker-end="url(#arrow)"/>`);
  }

  const claim = `${platform.services.length} services (${platformServices.length} platform services, ${apps.length} apps) behind one proxy, with their gateways, infrastructure and outside services`;
  return `<svg viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${escape(claim)}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker></defs>${out.join('')}</svg>`;
}

function table(headers: string[], rows: string[][]): string {
  if (rows.length === 0) return '<p class="lead">None.</p>';
  return `<div class="scroll"><table class="stack"><thead><tr>${headers.map((h) => `<th>${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell, i) => `<td data-l="${escape(headers[i] ?? '')}">${escape(cell)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}

/** The whole page. `source` says where the data came from, `generatedAt` when. */
export function page(platform: Platform, source: string, generatedAt: string): string {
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
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#0b0d14);--ink:light-dark(#111318,#e8ebf5);--muted:light-dark(#4a5060,#a3abc2);--co:light-dark(#1240e0,#7d9bff);--ev:light-dark(#b4005a,#ff7ab8);--zone:light-dark(#f3f4f6,#151821);--svc:light-dark(#eef2ff,#121a36);--card:light-dark(#ffffff,#0f1220);--rule:light-dark(#d5dae6,#2a3150)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-x:clip}
.strip{background:var(--co);color:#fff;padding:clamp(22px,3vw,40px) max(5vw,16px)}
.strip p{margin:0;opacity:.92;max-width:80ch}
h1{font-size:clamp(30px,4.4vw,46px);line-height:1.05;letter-spacing:-.02em;margin:0 0 10px;font-weight:650}
h2{font-size:24px;line-height:1.15;margin:0 0 12px;font-weight:650}
.band{padding:clamp(22px,3vw,44px) max(5vw,16px)}
.wrap{max-width:1520px;margin:0 auto}
.scroll{overflow-x:auto}
figure{margin:0}
figure svg{display:block;width:100%;min-width:1100px;height:auto;color:var(--ink)}
figcaption{color:var(--muted);font-size:15px;margin-top:10px;max-width:90ch}
svg text{font-size:12.5px;fill:var(--ink)}
svg .name{font-size:14px;font-weight:650}
svg .desc{fill:var(--muted)}
svg .tag{fill:var(--co);font-weight:600;font-size:12px}
svg .small{fill:var(--muted);font-size:11.5px}
svg .zl{font-size:13px;font-weight:650;fill:var(--muted)}
svg .al{font-size:11.5px;fill:var(--muted)}
.box{fill:var(--card);stroke:var(--ink);stroke-width:1.3}
.hot{stroke:var(--co);stroke-width:2.6}
.actor{fill:var(--zone);stroke:var(--ink);stroke-width:1.3;stroke-dasharray:4 3}
.outside{fill:var(--card);stroke:var(--muted);stroke-width:1.3;stroke-dasharray:6 4}
.zone{fill:var(--zone);stroke:none}
.zone.svc{fill:var(--svc)}
.ln{fill:none;stroke:var(--ink);stroke-width:1.4}
.req{fill:none;stroke:var(--co);stroke-width:1.8;color:var(--co)}
.dash{fill:none;stroke:var(--co);stroke-width:1.4;stroke-dasharray:5 4}
.ev{fill:none;stroke:var(--ev);stroke-width:1.6;stroke-dasharray:7 4;color:var(--ev)}
.out{fill:none;stroke:var(--muted);stroke-width:1.2;stroke-dasharray:3 4}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr));gap:clamp(20px,3vw,48px)}
.lead{color:var(--muted);margin:0 0 16px;max-width:80ch}
table{border-collapse:collapse;width:100%;font-size:15px}
th{text-align:left;font-weight:600;border-bottom:2px solid var(--ink);padding:8px 10px 6px 0}
td{border-bottom:1px solid var(--rule);padding:8px 10px 8px 0;vertical-align:top}
.key{display:flex;flex-wrap:wrap;gap:8px 22px;margin:14px 0 0;padding:0;list-style:none;color:var(--muted);font-size:14px}
.key i{display:inline-block;width:28px;height:0;border-top:2px solid;vertical-align:middle;margin-right:8px}
.warn{background:var(--zone)}
@media(max-width:600px){table{font-size:13px}.stack thead{display:none}.stack tr{display:grid;padding-block:10px;border-bottom:1px solid var(--rule)}.stack td{display:flex;justify-content:space-between;gap:12px;border:0;padding:3px 0}.stack td::before{content:attr(data-l);color:var(--muted);flex:none}}
</style>
</head>
<body>
<header class="strip"><div class="wrap">
<h1>personal-hub, as it runs</h1>
<p>${escape(`${platform.services.length} services behind one proxy. Drawn by bin/diagram from the containers' labels (${source}), ${generatedAt}.`)}</p>
</div></header>
<section class="band"><div class="wrap">
<div class="scroll"><figure>${drawing(platform)}<figcaption>Requests come in through the proxy (blue); the gateways compose the services' APIs; services share files through the files service and events through the message broker (pink: an event one service publishes and another consumes); dotted lines go to services outside the platform.</figcaption></figure></div>
<ul class="key"><li><i style="border-color:var(--co)"></i>a request and its address</li><li><i style="border-color:var(--ev);border-top-style:dashed"></i>events, by binding pattern</li><li><i style="border-color:var(--muted);border-top-style:dotted"></i>an outside service</li></ul>
</div></section>
${problems}
<section class="band"><div class="wrap">
<h2>Services</h2>
${services}
</div></section>
<section class="band"><div class="wrap cols">
<div><h2>Routes</h2>${routes}</div>
<div><h2>Outside services</h2>${outsideTable}</div>
</div></section>
</body>
</html>
`;
}
