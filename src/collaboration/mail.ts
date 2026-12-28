// Private host port. The owner broker resolves the verified recipient, sender,
// canonical navigation origin and credentials at dispatch. No client-supplied
// headers, body, address, URL or authentication ticket cross this boundary.
export interface AuthorizedConsultationNotice {
  readonly notificationId: string;
  readonly recipientRef: string;
  readonly navigationRef: string;
  readonly authorizationRef: string;
  readonly deadline: string;
  readonly template: "consultation-v1";
  readonly locale: "en" | "pt-BR";
}

export type TransportReceipt =
  | { state: "ACCEPTED"; providerMessageId: string }
  | { state: "UNKNOWN" | "UNAVAILABLE" | "DENIED" }
  | { state: "FAILED"; retryAfterMs?: number };

export interface EmailTransportPort {
  capabilities(): Promise<{
    available: boolean;
    statusLookup: boolean;
    idempotentSend: boolean;
  }>;
  send(input: AuthorizedConsultationNotice): Promise<TransportReceipt>;
  status?(notificationId: string): Promise<TransportReceipt>;
}

// No reachable, authenticated sender or verified recipient exists in
// standalone triage. A Worker binding cannot be invoked by the local CLI.
export const standaloneMail = Object.freeze({
  emailTransport: "NOT_CONFIGURED",
  email: "SUPPRESSED",
  emailReason: "NO_AUTHORIZED_RECIPIENT_OR_TRANSPORT",
} as const);
