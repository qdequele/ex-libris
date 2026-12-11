import type { CopyEvent } from '@exlibris/shared';

/**
 * The provenance timeline of a copy, one line per step (oldest first). A gift to someone with
 * the app is recorded twice (`given` then `received`, same loan): it becomes one line. Pure;
 * the wording comes from the caller.
 */
export type ProvenanceLine = { id: string; at: string; text: string };

export type ProvenanceLabels = {
  added: (date: string) => string;
  addedTo: (library: string, date: string) => string;
  lent: (name: string, date: string) => string;
  returned: (date: string) => string;
  given: (name: string, date: string) => string;
  received: (name: string, date: string) => string;
  moved: (library: string, date: string) => string;
  unknownName: string;
};

export function provenanceLines(
  events: readonly CopyEvent[],
  labels: ProvenanceLabels,
  formatDate: (value: string) => string,
): ProvenanceLine[] {
  const receivedLoans = new Set(
    events.filter((e) => e.type === 'received' && e.loan_id).map((e) => e.loan_id),
  );
  const lines: ProvenanceLine[] = [];
  for (const event of events) {
    const date = formatDate(event.at);
    const to = event.to.person_name ?? event.to.household_name ?? labels.unknownName;
    const from = event.from.person_name ?? event.from.household_name ?? labels.unknownName;
    let text: string;
    switch (event.type) {
      case 'added':
        text = event.to.household_name
          ? labels.addedTo(event.to.household_name, date)
          : labels.added(date);
        break;
      case 'lent':
        text = labels.lent(to, date);
        break;
      case 'returned':
        text = labels.returned(date);
        break;
      case 'given':
        // The matching `received` line says it better ("Offert par Claire").
        if (event.loan_id && receivedLoans.has(event.loan_id)) continue;
        text = labels.given(to, date);
        break;
      case 'received':
        text = labels.received(from, date);
        break;
      case 'moved':
        // From one of my libraries to another (`move_copy`).
        text = labels.moved(event.to.household_name ?? labels.unknownName, date);
        break;
    }
    lines.push({ id: event.id, at: event.at, text });
  }
  return lines;
}
