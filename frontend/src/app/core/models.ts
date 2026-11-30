export type UserRole = 'Admin' | 'Member';
export type AccountType = 'Cash' | 'Bank' | 'MobileBanking' | 'Card' | 'Other';
export type CategoryType = 'Income' | 'Expense';
/** DueIn / DueOut: money in / out of an account on a receivable or payable (not income or expense). */
export type TransactionType = 'Income' | 'Expense' | 'Transfer' | 'DueIn' | 'DueOut';

export const ACCOUNT_TYPES: AccountType[] = ['Cash', 'Bank', 'MobileBanking', 'Card', 'Other'];

export const ACCOUNT_ICONS: Record<AccountType, string> = {
  Cash: '💵',
  Bank: '🏦',
  MobileBanking: '📱',
  Card: '💳',
  Other: '👛',
};

/** A family member (Supabase auth user + profile). `isActive` is false until an admin approves them. */
export interface User {
  id: string;
  name: string;
  email: string | null;
  role: UserRole;
  relation: string | null;
  isActive: boolean;
}

export interface Account {
  id: number;
  name: string;
  type: AccountType;
  openingBalance: number;
  balance: number;
  note: string | null;
  isActive: boolean;
}

export interface AccountSave {
  name: string;
  type: AccountType;
  openingBalance: number;
  note: string | null;
  isActive: boolean;
}

export interface Category {
  id: number;
  nameEn: string;
  nameBn: string;
  type: CategoryType;
  icon: string;
  color: string;
  sortOrder: number;
  isActive: boolean;
}

export type CategorySave = Omit<Category, 'id'>;

export interface Transaction {
  id: number;
  type: TransactionType;
  amount: number;
  date: string; // yyyy-MM-dd
  accountId: number;
  accountName: string;
  toAccountId: number | null;
  toAccountName: string | null;
  categoryId: number | null;
  categoryNameEn: string | null;
  categoryNameBn: string | null;
  categoryIcon: string | null;
  categoryColor: string | null;
  memberId: string | null;
  memberName: string | null;
  note: string | null;
  createdById: string;
  createdByName: string;
  createdAt: string;
  projectId: number | null;
  projectName: string | null;
  quantity: number | null;
  unit: string | null;
  /** Set on DueIn / DueOut entries: the receivable or payable they belong to. */
  dueId: number | null;
  duePerson: string | null;
  dueKind: DueKind | null;
}

export interface TransactionSave {
  type: TransactionType;
  amount: number;
  date: string;
  accountId: number;
  toAccountId: number | null;
  categoryId: number | null;
  memberId: string | null;
  note: string | null;
  /** undefined = projects are not available, so the project columns are not sent at all. */
  projectId?: number | null;
  quantity?: number | null;
  unit?: string | null;
  /** DueIn / DueOut only: the receivable or payable this money belongs to. */
  dueId?: number | null;
}

export interface TransactionQuery {
  from: string;
  to: string;
  type?: TransactionType;
  accountId?: number;
  memberId?: string;
  search?: string;
  projectId?: number;
  page?: number;
  pageSize?: number;
}

export interface TransactionPage {
  items: Transaction[];
  total: number;
  totalIncome: number;
  totalExpense: number;
}

export interface UserSave {
  name: string;
  role: UserRole;
  relation: string | null;
  isActive: boolean;
}

export interface CategoryTotal {
  categoryId: number | null;
  nameEn: string;
  nameBn: string;
  icon: string;
  color: string;
  amount: number;
}

export interface MemberTotal {
  memberId: string | null;
  name: string;
  amount: number;
}

export interface MonthTotal {
  year: number;
  month: number;
  income: number;
  expense: number;
}

export interface Dashboard {
  year: number;
  month: number;
  income: number;
  expense: number;
  net: number;
  totalBalance: number;
  accounts: Account[];
  expenseByCategory: CategoryTotal[];
  expenseByMember: MemberTotal[];
  trend: MonthTotal[];
  recent: Transaction[];
}

export type DueKind = 'Receivable' | 'Payable';

/**
 * Money someone owes the family (Receivable) or the family owes someone (Payable).
 * `amount` is the starting amount; money moved through accounts since then is in
 * `added` (lent / borrowed more) and `paid` (collected / repaid). `outstanding` is what is left.
 */
export interface Due {
  id: number;
  kind: DueKind;
  person: string;
  amount: number;
  note: string | null;
  isSettled: boolean;
  createdById: string;
  added: number;
  paid: number;
  outstanding: number;
  entries: number;
  lastDate: string | null;
}

export type DueSave = Pick<Due, 'kind' | 'person' | 'amount' | 'note' | 'isSettled'>;

/** Money in or out of an account on a due. `added` = lent / borrowed more; otherwise collected / repaid. */
export interface DueMoveSave {
  dueId: number;
  added: boolean;
  amount: number;
  date: string;
  accountId: number;
  note: string | null;
}

/** For a Receivable, money out (lending) adds to it; for a Payable, money in (borrowing) adds to it. */
export function dueMoveType(kind: DueKind, added: boolean): 'DueIn' | 'DueOut' {
  return (kind === 'Receivable') === added ? 'DueOut' : 'DueIn';
}

export interface BalanceSummary {
  balance: number;
  receivable: number;
  payable: number;
  actual: number;
}

export interface Period {
  year: number;
  month: number;
}

/** A separate tally (e.g. house construction) that entries can be tagged with. Totals come from the database. */
export interface Project {
  id: number;
  name: string;
  budget: number | null;
  note: string | null;
  isDone: boolean;
  createdById: string;
  expense: number;
  income: number;
  entries: number;
  firstDate: string | null;
  lastDate: string | null;
}

export interface ProjectSave {
  name: string;
  budget: number | null;
  note: string | null;
  isDone: boolean;
}

/** The family the signed-in person belongs to. Every row in the database belongs to one family. */
export interface Family {
  id: number;
  name: string;
  inviteCode: string;
}

/** Sign-up either starts a new family or joins one with its invite code. */
export type SignUpFamily = { familyName: string } | { inviteCode: string };
