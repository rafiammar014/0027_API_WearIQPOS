const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
const VALID_PAYMENT_METHODS = ['TUNAI', 'QRIS', 'DEBIT'];

const roundMoney = (value) => Math.round(value * 100) / 100;

const parsePositiveInt = (value) => {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
};

const parseNonNegativeInt = (value) => {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
};

const parseNonNegativeNumber = (value) => {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

module.exports = {
  EMAIL_PATTERN,
  VALID_SIZES,
  VALID_PAYMENT_METHODS,
  roundMoney,
  parsePositiveInt,
  parseNonNegativeInt,
  parseNonNegativeNumber,
};
