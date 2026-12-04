import type { Session } from '@botiverse/oar';
import type { Binding, DeliveryMessage, DeliveryRecord, Disposition, Options, Query } from './contract.ts';

export type { Address, Attempt, Binding, Completion, DeliveryEvent, DeliveryMessage, DeliveryRecord,
  Disposition, Options as DeliveryOptions, Query, Receipt, Source, Stage, Status } from './contract.ts';

export interface DeliveryController {
  send(message: DeliveryMessage): DeliveryRecord;
  query(filter?: Query): DeliveryRecord[];
  bind(key: Binding, session: Session): () => void;
  applyDisposition(id: string, disposition: Disposition): boolean;
  close(): Promise<void>;
  wake(): void;
}

export function createCubeDelivery(options: Options): DeliveryController;
