const { timingSafeEqual } = require('node:crypto');

function requireWebhookSecret(req, res, next) {
  const expected = process.env.EMAIL_WEBHOOK_SECRET;
  // Fail closed so the endpoint stays unavailable until its shared secret is configured.
  if (!expected) return res.status(503).json({ error: 'Email webhook is not configured' });

  const supplied = req.get('x-webhook-secret') || '';
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  // Check lengths first because timingSafeEqual requires buffers of equal length.
  if (expectedBytes.length !== suppliedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) {
    return res.status(401).json({ error: 'Webhook authentication required' });
  }
  return next();
}

module.exports = { requireWebhookSecret };
