// Emails are compared case-insensitively: "Alice@x.com" and "alice@x.com"
// are the same account. New emails are stored in this form, and lookups use
// `lower(email) = normalizeEmail(input)` so older mixed-case rows still match.
function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : email;
}

module.exports = { normalizeEmail };
