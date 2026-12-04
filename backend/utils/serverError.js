function serverError(res, operation, error) {
  // Keep provider and database details in server logs; return only a generic error to callers.
  console.error(`[${operation}] failed`, error?.code || 'unknown');
  return res.status(500).json({ error: 'Request failed' });
}

module.exports = { serverError };
