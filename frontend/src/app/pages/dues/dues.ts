import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { todayIso } from '../../core/config';
import { I18N_PIPES, I18nService } from '../../core/i18n/i18n.service';
import { Account, Due, DueKind, DueSave, Transaction, dueMoveType } from '../../core/models';
import { Icon, Modal, dueTxLabel } from '../../shared/ui';

/** Money in or out on the open due (collected / repaid, or lent / borrowed more). */
interface MoveForm {
  added: boolean;
  amount: number | null;
  date: string;
  accountId: number | null;
  note: string;
}

/** New / edit form. `accountId` and `date` are used only for a new due given or received through an account. */
interface DueForm extends DueSave {
  accountId: number | null;
  date: string;
}

/**
 * Receivable (পাওনা) and payable (দেনা) amounts, one row per person.
 * Opening a row shows what is left and the money moved through accounts for it;
 * "Money received / paid" books that money (DueIn / DueOut): the account balance and
 * the amount left both change, but it is not counted as income or expense.
 */
@Component({
  selector: 'app-dues',
  imports: [FormsModule, Icon, Modal, ...I18N_PIPES],
  templateUrl: './dues.html',
})
export class DuesPage {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);
  protected readonly i18n = inject(I18nService);

  protected readonly tab = signal<DueKind>('Receivable');
  protected readonly all = signal<Due[]>([]);
  protected readonly accounts = signal<Account[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal('');

  protected readonly list = computed(() => this.all().filter((d) => d.kind === this.tab()));
  protected readonly totalOf = (kind: DueKind) =>
    this.all()
      .filter((d) => d.kind === kind && !d.isSettled)
      .reduce((sum, d) => sum + d.outstanding, 0);
  protected readonly receivable = computed(() => this.totalOf('Receivable'));
  protected readonly payable = computed(() => this.totalOf('Payable'));

  // ---------- Add / edit a due ----------
  protected readonly editing = signal<Due | 'new' | null>(null);
  protected readonly busy = signal(false);
  protected readonly formError = signal('');
  protected form: DueForm = this.blank();

  // ---------- One due opened: what is left, money in / out ----------
  private readonly viewingId = signal<number | null>(null);
  protected readonly viewing = computed(() => this.all().find((d) => d.id === this.viewingId()) ?? null);
  protected readonly entries = signal<Transaction[]>([]);
  protected readonly entriesLoaded = signal(false);
  protected readonly moving = signal(false);
  protected readonly viewError = signal('');
  protected move: MoveForm = this.blankMove(false, null);

  constructor() {
    this.load();
    this.api.accounts().subscribe({
      next: (list) => this.accounts.set(list.filter((a) => a.isActive)),
      error: (e) => this.error.set(this.i18n.error(e)),
    });
  }

  private blank(): DueForm {
    return { kind: this.tab(), person: '', amount: 0, note: null, isSettled: false, accountId: null, date: todayIso() };
  }

  private blankMove(added: boolean, due: Due | null): MoveForm {
    return {
      added,
      // Collecting / repaying usually clears what is left.
      amount: !added && due && due.outstanding > 0 ? due.outstanding : null,
      date: todayIso(),
      accountId: this.accounts()[0]?.id ?? null,
      note: '',
    };
  }

  private load(): void {
    this.api.dues().subscribe({
      next: (list) => {
        this.all.set(list);
        this.loaded.set(true);
        // ?due=ID (from a transaction list): open that one.
        const wanted = Number(this.route.snapshot.queryParamMap.get('due')) || null;
        if (wanted && this.viewingId() === null) {
          const d = list.find((x) => x.id === wanted);
          if (d) this.view(d);
          this.router.navigate([], { relativeTo: this.route, queryParams: { due: null }, replaceUrl: true });
        }
      },
      error: (e) => {
        this.error.set(this.i18n.error(e));
        this.loaded.set(true);
      },
    });
  }

  protected canEdit(d: Due): boolean {
    return this.auth.isAdmin() || d.createdById === this.auth.user()?.id;
  }

  protected canDeleteEntry(tx: Transaction): boolean {
    return this.auth.isAdmin() || tx.createdById === this.auth.user()?.id;
  }

  // ---------- Viewing one due ----------

  protected view(d: Due): void {
    this.tab.set(d.kind);
    this.viewingId.set(d.id);
    this.moving.set(false);
    this.viewError.set('');
    this.loadEntries(d.id);
  }

  protected closeView(): void {
    this.viewingId.set(null);
    this.entries.set([]);
  }

  private loadEntries(id: number): void {
    this.entriesLoaded.set(false);
    this.api.dueEntries(id).subscribe({
      next: (list) => {
        if (this.viewingId() !== id) return;
        this.entries.set(list);
        this.entriesLoaded.set(true);
      },
      error: () => {
        // Before 005_due_payments.sql there is no due_id column: show no entries.
        this.entries.set([]);
        this.entriesLoaded.set(true);
      },
    });
  }

  /** Entry being edited in the money form; null = a new entry. */
  protected readonly editingEntry = signal<Transaction | null>(null);

  protected startMove(added: boolean): void {
    const d = this.viewing();
    if (!d) return;
    this.move = this.blankMove(added, d);
    this.editingEntry.set(null);
    this.viewError.set('');
    this.moving.set(true);
  }

  protected editEntry(tx: Transaction): void {
    const d = this.viewing();
    if (!d || !this.canDeleteEntry(tx)) return;
    this.move = {
      added: dueMoveType(d.kind, true) === tx.type,
      amount: tx.amount,
      date: tx.date,
      accountId: tx.accountId,
      note: tx.note ?? '',
    };
    this.editingEntry.set(tx);
    this.viewError.set('');
    this.moving.set(true);
  }

  protected saveMove(): void {
    const d = this.viewing();
    if (!d || this.busy()) return;
    const amount = Number(this.move.amount);
    if (!(amount > 0) || !this.move.accountId || !this.move.date) {
      return this.viewError.set(this.i18n.t('err.validation'));
    }
    const entry = this.editingEntry();
    // When editing a payment, its old amount is free again.
    const room = d.outstanding + (entry && !this.move.added ? entry.amount : 0);
    if (!this.move.added && amount > room) {
      return this.viewError.set(this.i18n.t('err.DUE_OVERPAID'));
    }
    const body = {
      dueId: d.id,
      added: this.move.added,
      amount,
      date: this.move.date,
      accountId: this.move.accountId,
      note: this.move.note,
    };
    this.busy.set(true);
    (entry ? this.api.updateDueMove(entry.id, d.kind, body) : this.api.addDueMove(d.kind, body))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.moving.set(false);
          this.refreshView();
        },
        error: (e) => {
          this.busy.set(false);
          this.viewError.set(this.i18n.error(e));
        },
      });
  }

  protected deleteEntry(tx: Transaction): void {
    if (this.busy() || !confirm(this.i18n.t('due.confirmDeleteEntry'))) return;
    this.busy.set(true);
    this.viewError.set('');
    this.api.deleteTransaction(tx.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.refreshView();
      },
      error: (e) => {
        this.busy.set(false);
        this.viewError.set(this.i18n.error(e));
      },
    });
  }

  private refreshView(): void {
    const id = this.viewingId();
    this.load();
    if (id !== null) this.loadEntries(id);
  }

  protected entryLabel(tx: Transaction): string {
    return dueTxLabel(this.i18n, tx);
  }

  /** Money into the account shows as +, out of it as −. */
  protected entryIn(tx: Transaction): boolean {
    return tx.type === 'DueIn';
  }

  // ---------- Add / edit ----------

  protected open(d: Due | 'new'): void {
    if (d !== 'new' && !this.canEdit(d)) return;
    this.form =
      d === 'new'
        ? this.blank()
        : {
            kind: d.kind,
            person: d.person,
            amount: d.amount,
            note: d.note,
            isSettled: d.isSettled,
            accountId: null,
            date: todayIso(),
          };
    this.formError.set('');
    this.editing.set(d);
  }

  protected save(): void {
    const target = this.editing();
    if (!target || this.busy()) return;
    const amount = Number(this.form.amount);
    const viaAccount = target === 'new' && this.form.accountId !== null;
    if (!this.form.person.trim() || !(amount >= 0) || (viaAccount && (!(amount > 0) || !this.form.date))) {
      return this.formError.set(this.i18n.t('err.validation'));
    }
    const body: DueSave = {
      kind: this.form.kind,
      person: this.form.person,
      amount,
      note: this.form.note,
      isSettled: this.form.isSettled,
    };
    this.busy.set(true);
    const req$ =
      target === 'new'
        ? this.api.createDue(
            body,
            viaAccount ? { amount, date: this.form.date, accountId: this.form.accountId!, note: null } : undefined,
          )
        : this.api.updateDue(target.id, body);
    req$.subscribe({ next: () => this.done(), error: (e) => this.fail(e) });
  }

  protected remove(): void {
    const target = this.editing();
    if (!target || target === 'new' || this.busy() || !confirm(this.i18n.t('due.confirmDelete'))) return;
    this.busy.set(true);
    this.api.deleteDue(target.id).subscribe({
      next: () => {
        if (this.viewingId() === target.id) this.closeView();
        this.done();
      },
      error: (e) => this.fail(e),
    });
  }

  private done(): void {
    this.busy.set(false);
    this.editing.set(null);
    this.refreshView();
  }

  private fail(e: unknown): void {
    this.busy.set(false);
    this.formError.set(this.i18n.error(e));
  }
}
