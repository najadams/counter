// Everyday words for the accounts in the shop's books. The CSV export keeps the
// accounting names, for an accountant; the screens use these.
import { codeLabel } from './labels';

const ACCOUNTS: Record<string, string> = {
  INVENTORY: 'Stock, at what it cost you',
  AR: 'Customers owe you',
  DEPOSITS_PREPAIDS: 'Deposits and rent paid ahead',
  FIXED_ASSETS: 'Equipment, at what it cost',
  ACCUM_DEPRECIATION: 'Wear on equipment',
  AP_TRADE: 'You owe suppliers',
  AP_BILLS: 'Other bills to pay',
  TAX_PAYABLE: 'Tax to pay',
  CUSTOMER_CREDITS: 'Customers have paid ahead',
  LOANS_PAYABLE: 'Loans to pay back',
  OWNER_CAPITAL: 'Your own money put in',
  OPENING_EQUITY: 'Your stake when the books started',
  RETAINED_EARNINGS: 'Profit kept from earlier',
  OWNER_DRAWINGS: 'Taken out by the owner',
  CURRENT_EARNINGS: 'Profit since the books started',
  LEGACY_POSITION: 'Left after debts, without the money',
  CASH_OVER_SHORT: 'Money short when counted',
  EXP_BANK_FEES: 'Bank charges',
  EXP_UTILITIES: 'Light and water',
  UTILITIES: 'Light and water',
  EXP_COMMS: 'Phone and internet',
  COMMS: 'Phone and internet',
  EXP_OTHER: 'Other costs',
  BAD_DEBT: 'Debts customers will never pay',
  LOSS_BREAKAGE: 'Broken goods',
  BREAKAGE: 'Broken goods',
  LOSS_EXPIRY: 'Expired goods',
  EXPIRED: 'Expired goods',
  LOSS_THEFT: 'Stolen goods',
  THEFT_CONFIRMED: 'Stolen goods',
  LOSS_SHRINKAGE: 'Goods missing at stocktake',
  STOCKTAKE_VARIANCE_LOSS: 'Goods missing at stocktake',
  LOSS_CONSUMPTION: 'Goods used by staff',
  WORKER_CONSUMED_FREE: 'Goods used by staff, free',
  WORKER_CONSUMED_PAID: 'Goods used by staff, paid',
  LOSS_ASSET_DISPOSAL: 'Lost on equipment sold',
};

/** `fallback` is the account's own name, for places the shop named itself. */
export function moneyWord(code: string, fallback?: string): string {
  if (ACCOUNTS[code]) return ACCOUNTS[code];
  if (code.startsWith('EXP_')) return codeLabel(code.slice(4));
  return fallback ?? codeLabel(code);
}

const BILLS: Record<string, string> = {
  LOAN_INSTALLMENT: 'Loan payment', OWNER_LOAN_INSTALLMENT: 'Loan payment to the owner',
};
export const billWord = (code: string): string => BILLS[code] ?? codeLabel(code);

const DRIVERS: Record<string, string> = {
  salesVolumeChangeBps: 'How much you sell',
  sellingPriceChangeBps: 'Your selling prices',
  cogsChangeBps: 'What goods cost you',
  fixedExpenseChangeBps: 'Costs like rent and wages',
  variableExpenseChangeBps: 'Costs that rise with sales',
  collectionChangeBps: 'How much customers pay back',
  badDebtBps: 'Debts never paid',
  additionalInventoryLossBps: 'Extra goods lost',
  removeTopCustomer: 'Losing your biggest customer',
  removeTopProduct: 'Losing your best product',
};
export const driverWord = (key: string): string => DRIVERS[key] ?? key;
