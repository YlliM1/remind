export type Urgency = 'low' | 'normal' | 'critical';

export interface NotificationAction {
  /** Machine id passed back by the notification server: "done" | "snooze". */
  id: string;
  label: string;
}

export interface Notification {
  kind: 'single' | 'group';
  taskIds: number[];
  summary: string;
  body: string;
  urgency: Urgency;
  actions: NotificationAction[];
  /** Housekeeping message: short-lived and kept out of the notification history. */
  transient?: boolean;
  /** How long to show it (ms). Ignored for critical notifications, which stay until dismissed. */
  expireMs?: number;
}

export type SendResult = { ok: true; id: string } | { ok: false; error: string };

export interface Availability {
  ok: boolean;
  detail: string;
}

/**
 * A notifier must only report ok:true when the notification server has
 * confirmed it accepted the notification (e.g. returned an id).
 */
export interface Notifier {
  readonly name: string;
  available(): Promise<Availability>;
  send(n: Notification): Promise<SendResult>;
}
