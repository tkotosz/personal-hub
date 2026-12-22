// Checks of the labels bin/diagram reads (contract/labels.md), for `make contract-verify`.

import { list, type Labels } from './platform.ts';

/** A binding of the `events` exchange, as `rabbitmqctl list_bindings` gives it. */
export type Binding = { source_name: string; destination_name: string; destination_kind?: string; routing_key: string };

const WORD = /^([A-Za-z0-9_-]+|\*|#)$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;

/** An event type or binding pattern: words, `*` or `#`, separated by dots; `#` alone is every event. */
export function isPattern(value: string): boolean {
  if (value === '#') return true;
  const words = value.split('.');
  return words.length >= 2 && words.every((word) => WORD.test(word));
}

/** Problems with a service's event and outside-service labels (formats, own event types). */
export function labelProblems(service: string, labels: Labels): string[] {
  const problems: string[] = [];
  for (const type of list(labels['personal-hub.events.publishes'])) {
    if (!isPattern(type)) problems.push(`personal-hub.events.publishes: "${type}" is not an event type or pattern`);
    else if (!type.startsWith(`${service}.`)) problems.push(`personal-hub.events.publishes: "${type}" is not one of ${service}'s own types (${service}.…)`);
  }
  for (const pattern of list(labels['personal-hub.events.consumes'])) {
    if (!isPattern(pattern)) problems.push(`personal-hub.events.consumes: "${pattern}" is not a binding pattern`);
  }
  for (const id of list(labels['personal-hub.external'])) {
    if (!ID.test(id)) problems.push(`personal-hub.external: "${id}" is not an id (a-z, 0-9, -)`);
  }
  return problems;
}

/**
 * The label's consume patterns against the broker's bindings of the service's queues
 * (`<service>` or `<service>.*`) on the `events` exchange: both directions must match.
 */
export function bindingProblems(service: string, consumes: string[], bindings: Binding[]): string[] {
  const bound = new Set(
    bindings
      .filter((b) => b.source_name === 'events' && (b.destination_kind ?? 'queue') === 'queue')
      .filter((b) => b.destination_name === service || b.destination_name.startsWith(`${service}.`))
      .map((b) => b.routing_key),
  );
  const declared = new Set(consumes);
  const problems: string[] = [];
  for (const pattern of declared) {
    if (!bound.has(pattern)) problems.push(`consumes ${pattern}, but no queue of ${service} is bound to it on the events exchange`);
  }
  for (const pattern of bound) {
    if (!declared.has(pattern)) problems.push(`a queue of ${service} is bound to ${pattern}, but personal-hub.events.consumes does not list it`);
  }
  return problems;
}

/**
 * Whether a publisher's type or pattern can produce an event a binding pattern takes: word by
 * word, `*` matches any one word; `#` (any number of words) matches the rest.
 */
export function overlaps(published: string, bound: string): boolean {
  const a = published.split('.');
  const b = bound.split('.');
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === '#' || b[i] === '#') return true;
    if (a[i] === undefined || b[i] === undefined) return false;
    if (a[i] !== '*' && b[i] !== '*' && a[i] !== b[i]) return false;
  }
  return true;
}
