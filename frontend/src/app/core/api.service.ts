import { Injectable } from '@angular/core';
import { Observable, from } from 'rxjs';
import { supabase } from './config';
import { toAccount, toCategory, toDue, toProject, toTransaction, toUser } from './mappers';
import {
  Account,
  AccountSave,
  BalanceSummary,
  Due,
  DueKind,
  DueMoveSave,
  DueSave,
  dueMoveType,
  Category,
  CategorySave,
  CategoryType,
  Dashboard,
  Family,
  Project,
  ProjectSave,
  Transaction,
  TransactionPage,
  TransactionQuery,
  TransactionSave,
  User,
  UserSave,
} from './models';

/** Error with a code the UI translates (see `err.*` keys in translations.ts). */
export class AppError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

interface DbResult<T> {
  data: T | null;
  error: unknown;
}

async function unwrap<T>(query: PromiseLike<DbResult<T>>): Promise<T> {
  const { data, error } = await query;
  if (error) throw error;
  return data as T;
}

/**
 * Updates/deletes blocked by Row Level Security do not error, they just touch 0 rows.
 * Asking for the changed ids back turns that into a clear "not allowed".
 */
async function changedOne(query: PromiseLike<DbResult<unknown[]>>): Promise<void> {
  const rows = await unwrap(query);
  if (!rows || rows.length === 0) throw new AppError('FORBIDDEN');
}

const db = () => supabase();

/** All data access. Every method returns an Observable so pages can `.subscribe()`. */
@Injectable({ providedIn: 'root' })
export class ApiService {
  // ---------- Members ----------
  users(): Observable<User[]> {
    return from(
      unwrap(db().from('profiles').select('*').order('is_active', { ascending: true }).order('name')).then((rows) =>
        (rows as Record<string, unknown>[]).map(toUser),
      ),
    );
  }

  updateUser(id: string, body: UserSave): Observable<User> {
    return from(
      (async () => {
        const rows = await unwrap(
          db()
            .from('profiles')
            .update({ name: body.name.trim(), role: body.role, relation: body.relation, is_active: body.isActive })
            .eq('id', id)
            .select('*'),
        );
        if (!rows?.length) throw new AppError('FORBIDDEN');
        return toUser(rows[0]);
      })(),
    );
  }

  // ---------- Family ----------
  family(): Observable<Family> {
    return from(
      (async () => {
        const rows = (await unwrap(db().from('families').select('id, name, invite_code').limit(1))) as Record<string, unknown>[];
        if (!rows?.length) throw new AppError('NOT_FOUND');
        return { id: rows[0]['id'] as number, name: rows[0]['name'] as string, inviteCode: rows[0]['invite_code'] as string };
      })(),
    );
  }

  renameFamily(id: number, name: string): Observable<void> {
    return from(changedOne(db().from('families').update({ name: name.trim() }).eq('id', id).select('id')));
  }

  /** Admin only: a new invite code; the old one stops working. */
  regenerateInviteCode(): Observable<string> {
    return from(unwrap(db().rpc('regenerate_invite_code')).then((code) => code as string));
  }

  // ---------- Accounts ----------
  accounts(): Observable<Account[]> {
    return from(
      unwrap(db().from('account_balances').select('*').order('is_active', { ascending: false }).order('name')).then(
        (rows) => walletFirst((rows as Record<string, unknown>[]).map(toAccount)),
      ),
    );
  }

  createAccount(body: AccountSave): Observable<void> {
    return from(unwrap(db().from('accounts').insert(accountRow(body))).then(() => undefined));
  }

  updateAccount(id: number, body: AccountSave): Observable<void> {
    return from(changedOne(db().from('accounts').update(accountRow(body)).eq('id', id).select('id')));
  }

  /** Deletes an unused account; one with entries is deactivated instead, so history stays intact. */
  deleteAccount(id: number): Observable<void> {
    return from(deleteOrDeactivate('accounts', id));
  }

  // ---------- Categories ----------
  categories(type?: CategoryType): Observable<Category[]> {
    let q = db().from('categories').select('*');
    if (type) q = q.eq('type', type);
    return from(
      unwrap(q.order('type').order('sort_order').order('name_en')).then((rows) =>
        (rows as Record<string, unknown>[]).map(toCategory),
      ),
    );
  }

  createCategory(body: CategorySave): Observable<void> {
    return from(unwrap(db().from('categories').insert(categoryRow(body))).then(() => undefined));
  }

  updateCategory(id: number, body: CategorySave): Observable<void> {
    return from(
      (async () => {
        const current = (await unwrap(db().from('categories').select('type').eq('id', id).single())) as unknown as {
          type: string;
        };
        if (current.type !== body.type) {
          const used = await unwrap(db().from('transactions').select('id').eq('category_id', id).limit(1));
          if (used?.length) throw new AppError('CATEGORY_IN_USE');
        }
        await changedOne(db().from('categories').update(categoryRow(body)).eq('id', id).select('id'));
      })(),
    );
  }

  deleteCategory(id: number): Observable<void> {
    return from(deleteOrDeactivate('categories', id));
  }

  // ---------- Transactions ----------
  transactions(q: TransactionQuery): Observable<TransactionPage> {
    const pageSize = q.pageSize ?? 50;
    const page = q.page ?? 1;
    const filters = {
      p_from: q.from,
      p_to: q.to,
      p_type: q.type ?? null,
      p_account: q.accountId ?? null,
      p_member: q.memberId ?? null,
      p_search: q.search?.trim() || null,
      // Sent only when used, so the app still works before 003_projects.sql is run.
      ...(q.projectId ? { p_project: q.projectId } : {}),
    };
    return from(
      (async () => {
        const [rows, summary] = await Promise.all([
          unwrap(db().rpc('list_transactions', { ...filters, p_limit: pageSize, p_offset: (page - 1) * pageSize })),
          unwrap(db().rpc('transaction_summary', filters)),
        ]);
        const s = (summary as { total: number; income: number; expense: number }[])[0];
        return {
          items: (rows as Record<string, unknown>[]).map(toTransaction),
          total: Number(s?.total ?? 0),
          totalIncome: Number(s?.income ?? 0),
          totalExpense: Number(s?.expense ?? 0),
        };
      })(),
    );
  }

  transaction(id: number): Observable<Transaction> {
    return from(
      (async () => {
        const row = await unwrap(db().from('transaction_details').select('*').eq('id', id).maybeSingle());
        if (!row) throw new AppError('NOT_FOUND');
        return toTransaction(row);
      })(),
    );
  }

  createTransaction(body: TransactionSave): Observable<void> {
    return from(unwrap(db().from('transactions').insert(transactionRow(body))).then(() => undefined));
  }

  /** Saves several entries in one request (all or nothing), e.g. the same expense on many days. */
  createTransactions(bodies: TransactionSave[]): Observable<void> {
    return from(unwrap(db().from('transactions').insert(bodies.map(transactionRow))).then(() => undefined));
  }

  updateTransaction(id: number, body: TransactionSave): Observable<void> {
    return from(changedOne(db().from('transactions').update(transactionRow(body)).eq('id', id).select('id')));
  }

  deleteTransaction(id: number): Observable<void> {
    return from(changedOne(db().from('transactions').delete().eq('id', id).select('id')));
  }

  /**
   * Deletes several entries at once (e.g. one day's list). Returns how many were really deleted:
   * rows a member may not delete (someone else's) are silently skipped by Row Level Security.
   */
  deleteTransactions(ids: number[]): Observable<number> {
    return from(
      unwrap(db().from('transactions').delete().in('id', ids).select('id')).then((rows) => rows?.length ?? 0),
    );
  }

  // ---------- Dues (Receivable / Payable) ----------
  /** Dues with what is left on each: open ones first, biggest first. */
  dues(): Observable<Due[]> {
    return from(
      (async () => {
        const { data, error } = await db()
          .from('due_balances')
          .select('*')
          .order('is_settled')
          .order('outstanding', { ascending: false });
        // Before 005_due_payments.sql the view does not exist: fall back to the plain table.
        const rows = error
          ? await unwrap(db().from('dues').select('*').order('is_settled').order('amount', { ascending: false }))
          : data;
        return (rows as Record<string, unknown>[]).map(toDue);
      })(),
    );
  }

  /**
   * Dues with something left, for the entry form. Fails before 005_due_payments.sql
   * (no due_balances view), so the form can hide the option.
   */
  openDues(): Observable<Due[]> {
    return from(
      unwrap(
        db().from('due_balances').select('*').eq('is_settled', false).gt('outstanding', 0).order('person'),
      ).then((rows) => (rows as Record<string, unknown>[]).map(toDue)),
    );
  }

  /** Money moved through accounts on one due, newest first. */
  dueEntries(dueId: number): Observable<Transaction[]> {
    return from(
      unwrap(
        db()
          .from('transaction_details')
          .select('*')
          .eq('due_id', dueId)
          .order('date', { ascending: false })
          .order('id', { ascending: false }),
      ).then((rows) => (rows as Record<string, unknown>[]).map(toTransaction)),
    );
  }

  /**
   * Adds a due. With `first`, the starting amount moved through an account (e.g. lent from cash):
   * the due starts at 0 and that money is booked as its first entry, so the account balance follows.
   */
  createDue(body: DueSave, first?: Omit<DueMoveSave, 'dueId' | 'added'>): Observable<void> {
    return from(
      (async () => {
        const row = first ? { ...dueRow(body), amount: 0 } : dueRow(body);
        const created = (await unwrap(db().from('dues').insert(row).select('id'))) as { id: number }[];
        if (!first) return;
        const dueId = created[0].id;
        try {
          await unwrap(db().from('transactions').insert(dueMoveRow(body.kind, { ...first, dueId, added: true })));
        } catch (e) {
          await db().from('dues').delete().eq('id', dueId); // nothing half-saved
          throw e;
        }
      })(),
    );
  }

  updateDue(id: number, body: DueSave): Observable<void> {
    return from(changedOne(db().from('dues').update(dueRow(body)).eq('id', id).select('id')));
  }

  /** A due with money entries cannot be deleted (delete the entries first, or mark it settled). */
  deleteDue(id: number): Observable<void> {
    return from(
      (async () => {
        const { data, error } = await db().from('dues').delete().eq('id', id).select('id');
        if ((error as { code?: string } | null)?.code === '23503') throw new AppError('DUE_IN_USE');
        if (error) throw error;
        if (!data?.length) throw new AppError('FORBIDDEN');
      })(),
    );
  }

  updateDueMove(id: number, kind: DueKind, body: DueMoveSave): Observable<void> {
    return from(changedOne(db().from('transactions').update(dueMoveRow(kind, body)).eq('id', id).select('id')));
  }

  /** Money collected / repaid (or lent / borrowed more) on a due, through an account. */
  addDueMove(kind: DueKind, body: DueMoveSave): Observable<void> {
    return from(unwrap(db().from('transactions').insert(dueMoveRow(kind, body))).then(() => undefined));
  }

  /** Account total, open receivables/payables and the "actual" balance (balance + receivable − payable). */
  balanceSummary(): Observable<BalanceSummary> {
    return from(
      unwrap(db().rpc('balance_summary')).then((raw) => {
        const s = (raw ?? {}) as Partial<BalanceSummary>;
        return {
          balance: Number(s.balance ?? 0),
          receivable: Number(s.receivable ?? 0),
          payable: Number(s.payable ?? 0),
          actual: Number(s.actual ?? 0),
        };
      }),
    );
  }

  // ---------- Projects ----------
  /** Projects with their totals: running ones first, newest first. */
  projects(): Observable<Project[]> {
    return from(
      unwrap(
        db().from('project_totals').select('*').order('is_done').order('created_at', { ascending: false }),
      ).then((rows) => (rows as Record<string, unknown>[]).map(toProject)),
    );
  }

  project(id: number): Observable<Project> {
    return from(
      (async () => {
        const row = await unwrap(db().from('project_totals').select('*').eq('id', id).maybeSingle());
        if (!row) throw new AppError('NOT_FOUND');
        return toProject(row);
      })(),
    );
  }

  createProject(body: ProjectSave): Observable<void> {
    return from(unwrap(db().from('projects').insert(projectRow(body))).then(() => undefined));
  }

  updateProject(id: number, body: ProjectSave): Observable<void> {
    return from(changedOne(db().from('projects').update(projectRow(body)).eq('id', id).select('id')));
  }

  /** Only an empty project can be deleted; one with entries must be marked done instead. */
  deleteProject(id: number): Observable<void> {
    return from(
      (async () => {
        const { data, error } = await db().from('projects').delete().eq('id', id).select('id');
        if ((error as { code?: string } | null)?.code === '23503') throw new AppError('PROJECT_IN_USE');
        if (error) throw error;
        if (!data?.length) throw new AppError('FORBIDDEN');
      })(),
    );
  }

  // ---------- Reports ----------
  /**
   * Every entry between two dates (inclusive), oldest first, read in pages of 1000
   * (the most Supabase returns per request).
   */
  reportTransactions(q: Omit<TransactionQuery, 'page' | 'pageSize'>): Observable<Transaction[]> {
    const filters = {
      p_from: q.from,
      p_to: q.to,
      p_type: q.type ?? null,
      p_account: q.accountId ?? null,
      p_member: q.memberId ?? null,
      p_search: q.search?.trim() || null,
      // Sent only when used, so the app still works before 003_projects.sql is run.
      ...(q.projectId ? { p_project: q.projectId } : {}),
    };
    const chunk = 1000;
    return from(
      (async () => {
        const all: Transaction[] = [];
        for (let offset = 0; ; offset += chunk) {
          const rows = (await unwrap(
            db()
              .rpc('filtered_transactions', filters)
              .order('date', { ascending: true })
              .order('id', { ascending: true })
              .range(offset, offset + chunk - 1),
          )) as Record<string, unknown>[];
          all.push(...rows.map(toTransaction));
          if (rows.length < chunk) return all;
        }
      })(),
    );
  }

  /**
   * Total of all accounts at the start of `date` (before that day's entries):
   * today's total minus everything (income − expense, due money in − out) dated on or after it.
   */
  openingBalance(date: string): Observable<number> {
    return from(
      (async () => {
        const [accounts, summary] = await Promise.all([
          unwrap(db().from('account_balances').select('balance')),
          unwrap(db().rpc('transaction_summary', { p_from: date, p_to: '9999-12-31' })),
        ]);
        const now = (accounts as { balance: number }[]).reduce((sum, a) => sum + Number(a.balance ?? 0), 0);
        const s = (summary as { income: number; expense: number; due_in?: number; due_out?: number }[])[0];
        const later =
          Number(s?.income ?? 0) - Number(s?.expense ?? 0) + Number(s?.due_in ?? 0) - Number(s?.due_out ?? 0);
        return now - later;
      })(),
    );
  }

  /** Year of the oldest entry, or null when there are none. */
  firstTransactionYear(): Observable<number | null> {
    return from(
      unwrap(db().from('transactions').select('date').order('date', { ascending: true }).limit(1)).then((rows) => {
        const d = (rows as { date: string }[] | null)?.[0]?.date;
        return d ? Number(d.slice(0, 4)) : null;
      }),
    );
  }

  // ---------- Dashboard ----------
  dashboard(year: number, month: number): Observable<Dashboard> {
    return from(
      unwrap(db().rpc('dashboard', { p_year: year, p_month: month })).then((raw) => {
        const d = raw as Dashboard & { recent: Record<string, unknown>[] };
        return { ...d, accounts: walletFirst(d.accounts), recent: d.recent.map(toTransaction) };
      }),
    );
  }
}

/** Keeps the order but moves the "Wallet" account(s) to the front; inactive accounts stay last. */
function walletFirst<T extends { name: string; isActive?: boolean }>(list: T[]): T[] {
  const rank = (a: T) => (a.isActive === false ? 2 : /wallet|ওয়ালেট/i.test(a.name) ? 0 : 1);
  return list.map((a, i) => ({ a, i })).sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i).map((x) => x.a);
}

function accountRow(b: AccountSave) {
  return {
    name: b.name.trim(),
    type: b.type,
    opening_balance: Number(b.openingBalance) || 0,
    note: b.note?.trim() || null,
    is_active: b.isActive,
  };
}

function categoryRow(b: CategorySave) {
  return {
    name_en: b.nameEn.trim(),
    name_bn: b.nameBn.trim(),
    type: b.type,
    icon: b.icon?.trim() || '📦',
    color: b.color?.trim() || '#64748b',
    sort_order: Number(b.sortOrder) || 0,
    is_active: b.isActive,
  };
}

function dueRow(b: DueSave) {
  return {
    kind: b.kind,
    person: b.person.trim(),
    amount: Math.round((Number(b.amount) || 0) * 100) / 100,
    note: b.note?.trim() || null,
    is_settled: b.isSettled,
  };
}

function dueMoveRow(kind: DueKind, b: DueMoveSave) {
  return {
    type: dueMoveType(kind, b.added),
    amount: Math.round((Number(b.amount) || 0) * 100) / 100,
    date: b.date,
    account_id: b.accountId,
    due_id: b.dueId,
    note: b.note?.trim() || null,
  };
}

function projectRow(b: ProjectSave) {
  const budget = b.budget == null || (b.budget as unknown) === '' ? null : Number(b.budget);
  return {
    name: b.name.trim(),
    budget: budget != null && budget >= 0 ? Math.round(budget * 100) / 100 : null,
    note: b.note?.trim() || null,
    is_done: b.isDone,
  };
}

function transactionRow(b: TransactionSave): Record<string, unknown> {
  if (b.type === 'DueIn' || b.type === 'DueOut') {
    return {
      type: b.type,
      amount: Math.round(b.amount * 100) / 100,
      date: b.date,
      account_id: b.accountId,
      due_id: b.dueId,
      member_id: b.memberId,
      note: b.note?.trim() || null,
    };
  }
  const transfer = b.type === 'Transfer';
  const qty = Number(b.quantity) || 0;
  const project = transfer ? null : (b.projectId ?? null);
  return {
    type: b.type,
    amount: Math.round(b.amount * 100) / 100,
    date: b.date,
    account_id: b.accountId,
    to_account_id: transfer ? b.toAccountId : null,
    category_id: transfer ? null : b.categoryId,
    member_id: b.memberId,
    note: b.note?.trim() || null,
    // Left out when the form could not load projects (003_projects.sql not run yet).
    ...(b.projectId === undefined
      ? {}
      : {
          project_id: project,
          quantity: project && qty > 0 ? Math.round(qty * 1000) / 1000 : null,
          unit: project && qty > 0 ? b.unit?.trim() || null : null,
        }),
  };
}

async function deleteOrDeactivate(table: 'accounts' | 'categories', id: number): Promise<void> {
  const { data, error } = await db().from(table).delete().eq('id', id).select('id');
  if (!error) {
    if (!data?.length) throw new AppError('FORBIDDEN');
    return;
  }
  // 23503 = still referenced by transactions → keep it, just hide it.
  if ((error as { code?: string }).code !== '23503') throw error;
  await changedOne(db().from(table).update({ is_active: false }).eq('id', id).select('id'));
}
