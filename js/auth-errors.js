const AUTH_MESSAGES = new Map([
  ["invalid_credentials", "The email address or password could not be verified."],
  ["email_not_confirmed", "Please confirm your email address before signing in."],
  ["user_already_exists", "An account may already exist for this email. Try signing in or resetting your password."],
  ["weak_password", "Choose a stronger password and try again."],
  ["over_request_rate_limit", "Too many requests. Please wait a little before trying again."],
  ["otp_expired", "This confirmation or reset link has expired. Request a new link."],
  ["same_password", "Choose a password different from your current password."],
  ["session_not_found", "Your session has expired. Please sign in again."],
]);

const ACTION_FALLBACKS = Object.freeze({
  login: "We could not sign you in. Check your details and try again.",
  signup: "We could not create your account. Please review your details and try again.",
  "forgot-password": "We could not process that request. Please try again shortly.",
  "reset-password": "We could not update your password. Request a new reset link if the problem continues.",
});

export function getAuthErrorMessage(error, action) {
  const code = error && typeof error.code === "string" ? error.code : "";
  return AUTH_MESSAGES.get(code) || ACTION_FALLBACKS[action] || "Your request could not be completed. Please try again.";
}
