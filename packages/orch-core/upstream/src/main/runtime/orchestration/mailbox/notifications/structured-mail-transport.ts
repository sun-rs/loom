import type { MessageRow } from '../../db/orchestration-records'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'

export interface StructuredMailTransport {
  send(
    reservation: Readonly<StructuredMailSendRow>,
    message: Readonly<MessageRow>
  ): Promise<'accepted' | 'refused' | 'unknown'>
}
