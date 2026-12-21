const EMAIL_PREFERENCE_KEYS = {
  CREDIT_ISSUED: "issuedEmailEnabled",
  CREDIT_EXPIRING: "expiryReminderEnabled",
  CREDIT_REVERSED: "reversalEmailEnabled",
};

export function isEmailTypeEnabled(settings, type) {
  if (settings?.emailNotificationsEnabled === false) return false;
  const key = EMAIL_PREFERENCE_KEYS[type];
  if (!key) return false;
  if (type === "CREDIT_EXPIRING") return settings?.[key] === true;
  return settings?.[key] !== false;
}

export function shouldQueueManualReversalEmail(settings, notifyCustomer) {
  return notifyCustomer === true &&
    settings?.issuedEmailMode === "CREDITFLOW_CUSTOM" &&
    isEmailTypeEnabled(settings, "CREDIT_REVERSED");
}
