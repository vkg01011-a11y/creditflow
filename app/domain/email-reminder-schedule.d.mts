export type ExpiryReminderSettings = {
  emailNotificationsEnabled?: boolean;
  issuedEmailMode: string;
  expiryReminderEnabled: boolean;
  expiryReminderDays?: unknown;
};

export function normalizeExpiryReminderDays(value: unknown): number[];
export function hasExpiryReminderScheduleChanged(
  previous: ExpiryReminderSettings | null | undefined,
  next: ExpiryReminderSettings,
): boolean;
export function expiryScanResetFields(scheduleChanged: boolean): {
  lastExpiryScanAt: null;
  expiryScanInProgress: false;
  expiryScanCursor: null;
} | Record<string, never>;
