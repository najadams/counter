// Words for the codes the database stores, so no screen shows WALK_IN or
// COUNTER to the people reading it.

/** SALE_COMPLETED → "Sale completed". For codes with no name of their own. */
export function codeLabel(code: string): string {
  const words = code.replace(/_/g, ' ').toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const CHANNELS: Record<string, string> = { WALK_IN: 'Walk-in', WHOLESALE: 'Wholesale', ROUTE: 'Route', ANY: 'Any' };
export const channelLabel = (code: string): string => CHANNELS[code] ?? codeLabel(code);

const ROLES: Record<string, string> = { COUNTER: 'Cashier' };
export const roleLabel = (code: string): string => ROLES[code] ?? codeLabel(code);

const PAYMENTS: Record<string, string> = {
  CASH: 'Cash', MOMO_MTN: 'MTN MoMo', MOMO_VODAFONE: 'Telecel Cash', MOMO_AIRTELTIGO: 'AirtelTigo Money',
  BANK_TRANSFER: 'Bank transfer', CREDIT: 'Pay later',
};
export const paymentLabel = (code: string): string => PAYMENTS[code] ?? codeLabel(code);
