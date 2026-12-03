import { createProgramStatusOscScanner } from './orca/osc-scanner.ts';
import type { ProgramStatusReport } from './orca/osc-protocol.ts';

// Orca's OSC record ceiling. Losing child coverage keeps a conservative busy result until reset.
const MAX_ACTIVE_CHILDREN = 255;

export interface AgyOscState {
  readonly root: ProgramStatusReport | null;
  readonly backgroundBusy: boolean;
}

/** One observer per bound PTY generation. Suitable for replay or a host that sees raw PTY output. */
export function createAgyOscObserver(): (data: string) => AgyOscState[] {
  const scan = createProgramStatusOscScanner();
  let root: ProgramStatusReport | null = null;
  const children = new Set<string>();
  let overflow = false;
  return (data) => {
    const states: AgyOscState[] = [];
    for (const event of scan(data)) {
      if (event.type === 'query') continue;
      if (event.type !== 'report' || (event.report.id === null && event.report.state === 'clear')) {
        root = null;
        children.clear();
        overflow = false;
      } else if (event.report.id === null) {
        root = event.report;
      } else if (event.report.state === 'working' || event.report.state === 'blocked') {
        if (children.size < MAX_ACTIVE_CHILDREN) children.add(event.report.id);
        else if (!children.has(event.report.id)) overflow = true;
      } else if (event.report.state === 'clear') {
        const id = event.report.id;
        for (const child of children) {
          if (child === id || child.startsWith(`${id}/`)) children.delete(child);
        }
      } else {
        children.delete(event.report.id);
      }
      states.push({ root, backgroundBusy: overflow || children.size > 0 });
    }
    return states;
  };
}
