import type { DeliveryEvent, DeliveryRecord } from './contract.ts';

export function openJournal(directory: string): {
  messages: DeliveryRecord[];
  saveBatch(entries: { record?: DeliveryRecord; event?: Omit<DeliveryEvent, 'eventId'> }[]): void;
  next(): DeliveryEvent | undefined;
  ack(id: number): void;
  close(): void;
};
