/**
 * Rewario provider registry.
 * Public browser configuration contains identifiers/status only, never secrets.
 * All providers remain disabled until partner approval and server-side setup.
 */
const PROVIDERS = Object.freeze({
  payments: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["PAYMENT_PROVIDER", "PAYMENT_SECRET_KEY", "PAYMENT_WEBHOOK_SECRET"] }),
  vtu: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["VTU_PRIMARY_PROVIDER", "VTU_PRIMARY_API_URL", "VTU_PRIMARY_API_KEY", "VTU_BACKUP_PROVIDER", "VTU_BACKUP_API_URL", "VTU_BACKUP_API_KEY"] }),
  bills: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["BILL_PROVIDER", "BILL_PROVIDER_API_URL", "BILL_PROVIDER_API_KEY"] }),
  sms: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["SMS_PROVIDER", "SMS_API_KEY"] }),
  whatsapp: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["WHATSAPP_PROVIDER", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID"] }),
  email: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["EMAIL_PROVIDER", "EMAIL_API_KEY", "EMAIL_FROM_ADDRESS"] }),
  ai: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL"] }),
  logistics: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["LOGISTICS_PROVIDER", "LOGISTICS_API_URL", "LOGISTICS_API_KEY"] }),
  travel: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["TRAVEL_PROVIDER", "TRAVEL_API_URL", "TRAVEL_API_KEY", "TRAVEL_WEBHOOK_SECRET"] }),
  mobility: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["MOBILITY_PROVIDER", "MOBILITY_API_URL", "MOBILITY_API_KEY", "MOBILITY_WEBHOOK_SECRET"] }),
  voice_call: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["VOICE_PROVIDER", "VOICE_API_URL", "VOICE_API_KEY"] }),
  travel: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["TRAVEL_PROVIDER", "TRAVEL_API_URL", "TRAVEL_API_KEY", "TRAVEL_WEBHOOK_SECRET"] }),
  mobility: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["MOBILITY_PROVIDER", "MOBILITY_API_URL", "MOBILITY_API_KEY", "MOBILITY_WEBHOOK_SECRET"] }),
  voice_call: Object.freeze({ status: "awaiting_approval", enabled: false, required: ["VOICE_PROVIDER", "VOICE_API_URL", "VOICE_API_KEY"] })
});

export function getProviderStatus(name) {
  if (!Object.hasOwn(PROVIDERS, name)) throw new TypeError("Unknown Rewario provider category.");
  const provider = PROVIDERS[name];
  return Object.freeze({ category: name, status: provider.status, enabled: provider.enabled, requiredConfiguration: [...provider.required] });
}

export function listProviderStatuses() {
  return Object.keys(PROVIDERS).map(getProviderStatus);
}
