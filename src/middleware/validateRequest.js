const { validationResult } = require('express-validator');

function rejectIfInvalid(req, res) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  const first = errors.array()[0];
  res.status(400).json({
    error: first.msg || 'Check the form and try again',
    errors: errors.array(),
  });
  return true;
}

module.exports = rejectIfInvalid;
