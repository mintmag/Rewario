const AUTH_MESSAGES = new Map([
  ["invalid_credentials", "The email address or password could not be verified."],
  ["email_not_confirmed", "Please confirm your email address before signing in."],
  ["user_already_exists", "An account may already exist for this email. Try signing in or resetting your password."],
  ["weak_password", "Choose a stronger password and try again."],
  ["over_request_rate_limit", "Too many requests. Please wait a little before trying again."],
  ["otp_expired", "This confirmation or reset link has expired. Request a new link."],
  ["same_password", "Choose a password different from your current password."],
  ["session_not_found", "Your session has expired. Please sign in again."],
  ["passkey_disabled", "Passkey sign-in is not enabled for this Rewario project yet. Use your password or Google sign-in for now."],
  ["webauthn_credential_not_found", "No passkey is registered for this account on this device yet. Sign in normally, then add one from Account Profile."],
  ["webauthn_challenge_expired", "The passkey request expired. Please try again."],
  ["webauthn_verification_failed", "Your device could not verify this passkey. Try again or use another sign-in method."],
  ["provider_disabled", "Google sign-in is not enabled for this Rewario project yet. Use email and password for now."],
]);

const ACTION_FALLBACKS = Object.freeze({
  login: "We could not sign you in. Check your details and try again.",
  signup: "We could not create your account. Please review your details and try again.",
  google: "Google sign-in could not start. Confirm that Google is enabled for Rewario Auth, then try again.",
  passkey: "Passkey sign-in could not be completed. If you have not registered a passkey, sign in normally and add one from Account Profile.",
  "forgot-password": "We could not process that request. Please try again shortly.",
  "reset-password": "We could not update your password. Request a new reset link if the problem continues.",
});

export function getAuthErrorMessage(error, action) {
  const code = error && typeof error.code === "string" ? error.code : "";
  if (AUTH_MESSAGES.has(code)) return AUTH_MESSAGES.get(code);
  const message = error && typeof error.message === "string" ? error.message.toLowerCase() : "";
  if (message.includes("provider") && (message.includes("disabled") || message.includes("not enabled"))) {
    return AUTH_MESSAGES.get("provider_disabled");
  }
  if (message.includes("passkey") && (message.includes("disabled") || message.includes("not enabled"))) {
    return AUTH_MESSAGES.get("passkey_disabled");
  }
  return ACTION_FALLBACKS[action] || "Your request could not be completed. Please try again.";
}
