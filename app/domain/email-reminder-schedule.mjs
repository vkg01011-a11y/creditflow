const SUPPORTED_REMINDER_DAYS = [1, 3, 7];

export function normalizeExpiryReminderDays(value) {
  const source = Array.isArray(value) ? value : [7, 1];
  return [...new Set(
    source
      .map(Number)
      .filter((day) => SUPPORTED_REMINDER_DAYS.includes(day)),
  )].sort((a, b) => b - a);
}

export function hasExpiryReminderScheduleChanged(previous, next) {
  if (!previous) return false;

  const previousDays = normalizeExpiryReminderDays(previous.expiryReminderDays);
  const nextDays = normalizeExpiryReminderDays(next.expiryReminderDays);

  return previous.emailNotificationsEnabled !== next.emailNotificationsEnabled ||
    previous.issuedEmailMode !== next.issuedEmailMode ||
    previous.expiryReminderEnabled !== next.expiryReminderEnabled ||
    JSON.stringify(previousDays) !== JSON.stringify(nextDays);
}

export function expiryScanResetFields(scheduleChanged) {
  return scheduleChanged
    ? {
        lastExpiryScanAt: null,
        expiryScanInProgress: false,
        expiryScanCursor: null,
      }
    : {};
}
