-- =====================================================================
-- MoneyFlow — Money in / out on a receivable or payable
-- Run once in Supabase → SQL Editor, after 004_families.sql.
--
--   A due (002_dues.sql) can now carry entries that move real money through
--   an account, without counting as income or expense:
--     DueIn  = money came into an account  (receivable collected, or money borrowed)
--     DueOut = money left an account       (payable paid, or money lent)
--   For a Receivable, DueOut adds to what is owed and DueIn reduces it.
--   For a Payable,    DueIn adds to what is owed and DueOut reduces it.
--   dues.amount stays the starting amount (owed before any of these entries);
--   due_balances.outstanding = amount + added − paid, never below zero.
--   Account balances include these entries; income/expense totals do not.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Entries: two new types, linked to a due
-- ---------------------------------------------------------------------
alter table public.transactions
  add column due_id bigint references public.dues (id) on delete restrict;

create index transactions_due_idx on public.transactions (due_id);

alter table public.transactions drop constraint transactions_type_check;
alter table public.transactions add constraint transactions_type_check
  check (type in ('Income', 'Expense', 'Transfer', 'DueIn', 'DueOut'));

alter table public.transactions drop constraint transactions_shape;
alter table public.transactions add constraint transactions_shape check (
     (type = 'Transfer' and to_account_id is not null and to_account_id <> account_id
      and category_id is null and due_id is null)
  or (type in ('Income', 'Expense') and category_id is not null and to_account_id is null and due_id is null)
  or (type in ('DueIn', 'DueOut') and due_id is not null and category_id is null
      and to_account_id is null and project_id is null));

-- Category is checked only for income/expense now.
create or replace function public.prepare_transaction() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.type in ('Income', 'Expense') and not exists (
       select 1 from public.categories c where c.id = new.category_id and c.type = new.type) then
    raise exception 'CATEGORY_REQUIRED';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    new.updated_at := null;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

-- The due must belong to the same family too.
create or replace function public.set_family_transaction() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    new.family_id := old.family_id;
  elsif auth.uid() is not null then
    new.family_id := public.my_family();
    if new.family_id is null then
      raise exception 'FORBIDDEN';
    end if;
  end if;
  if not exists (select 1 from public.accounts where id = new.account_id and family_id = new.family_id)
     or (new.to_account_id is not null and not exists (
           select 1 from public.accounts where id = new.to_account_id and family_id = new.family_id))
     or (new.category_id is not null and not exists (
           select 1 from public.categories where id = new.category_id and family_id = new.family_id))
     or (new.project_id is not null and not exists (
           select 1 from public.projects where id = new.project_id and family_id = new.family_id))
     or (new.member_id is not null and not exists (
           select 1 from public.profiles where id = new.member_id and family_id = new.family_id))
     or (new.due_id is not null and not exists (
           select 1 from public.dues where id = new.due_id and family_id = new.family_id)) then
    raise exception 'INVALID_REFERENCE';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- Views
-- ---------------------------------------------------------------------
-- DueIn adds to the account, DueOut takes from it (same columns as before).
create or replace view public.account_balances with (security_invoker = true) as
select
  a.id, a.name, a.type, a.opening_balance, a.note, a.is_active, a.created_at,
  a.opening_balance
    + coalesce((select sum(case when t.type in ('Income', 'DueIn') then t.amount else -t.amount end)
                from public.transactions t where t.account_id = a.id), 0)
    + coalesce((select sum(t.amount)
                from public.transactions t where t.type = 'Transfer' and t.to_account_id = a.id), 0)
    as balance
from public.accounts a;

-- Same columns as before, with the due appended.
create or replace view public.transaction_details with (security_invoker = true) as
select
  t.id, t.type, t.amount, t.date,
  t.account_id, a.name as account_name,
  t.to_account_id, ta.name as to_account_name,
  t.category_id, c.name_en as category_name_en, c.name_bn as category_name_bn,
  c.icon as category_icon, c.color as category_color,
  t.member_id, m.name as member_name,
  t.note,
  t.created_by, cb.name as created_by_name,
  t.created_at,
  t.project_id, p.name as project_name,
  t.quantity, t.unit,
  t.due_id, du.person as due_person, du.kind as due_kind
from public.transactions t
join public.accounts a on a.id = t.account_id
left join public.accounts ta on ta.id = t.to_account_id
left join public.categories c on c.id = t.category_id
left join public.profiles m on m.id = t.member_id
left join public.profiles cb on cb.id = t.created_by
left join public.projects p on p.id = t.project_id
left join public.dues du on du.id = t.due_id;

-- One row per due: starting amount, what was added and paid since, what is left.
create view public.due_balances with (security_invoker = true) as
select
  d.id, d.kind, d.person, d.amount, d.note, d.is_settled, d.created_by, d.created_at,
  coalesce(sum(t.amount) filter (where (d.kind = 'Receivable') = (t.type = 'DueOut')), 0) as added,
  coalesce(sum(t.amount) filter (where (d.kind = 'Receivable') <> (t.type = 'DueOut')), 0) as paid,
  d.amount
    + coalesce(sum(t.amount) filter (where (d.kind = 'Receivable') = (t.type = 'DueOut')), 0)
    - coalesce(sum(t.amount) filter (where (d.kind = 'Receivable') <> (t.type = 'DueOut')), 0) as outstanding,
  count(t.id) as entries,
  max(t.date) as last_date
from public.dues d
left join public.transactions t on t.due_id = d.id
group by d.id;

revoke all on public.due_balances from anon;

-- ---------------------------------------------------------------------
-- What is left can never go below zero; a due's kind is fixed once it has entries.
-- (AFTER triggers see the finished statement, so a whole day deleted at once is checked as a whole.)
-- ---------------------------------------------------------------------
create function public.check_due_left() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_table_name = 'dues' then
    if new.kind <> old.kind and exists (select 1 from public.transactions where due_id = new.id) then
      raise exception 'DUE_IN_USE';
    end if;
    if exists (select 1 from public.due_balances where id = new.id and outstanding < 0) then
      raise exception 'DUE_OVERPAID';
    end if;
    return null;
  end if;

  if (tg_op <> 'DELETE' and new.due_id is not null
      and exists (select 1 from public.due_balances where id = new.due_id and outstanding < 0))
     or (tg_op <> 'INSERT' and old.due_id is not null
      and exists (select 1 from public.due_balances where id = old.due_id and outstanding < 0)) then
    raise exception 'DUE_OVERPAID';
  end if;
  return null;
end;
$$;

create trigger z_due_left after insert or update or delete on public.transactions
  for each row execute function public.check_due_left();
create trigger z_due_left after update on public.dues
  for each row execute function public.check_due_left();

-- ---------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------
-- Search also finds the due's person (same signature, so "create or replace").
create or replace function public.filtered_transactions(
  p_from date, p_to date,
  p_type text default null, p_account bigint default null,
  p_member uuid default null, p_search text default null,
  p_project bigint default null)
returns setof public.transaction_details
language sql stable set search_path = public as $$
  select * from public.transaction_details d
  where d.date between p_from and p_to
    and (p_type is null or d.type = p_type)
    and (p_account is null or d.account_id = p_account or d.to_account_id = p_account)
    and (p_member is null or d.member_id = p_member)
    and (p_project is null or d.project_id = p_project)
    and (p_search is null or p_search = ''
         or d.note ilike '%' || p_search || '%'
         or d.category_name_en ilike '%' || p_search || '%'
         or d.category_name_bn ilike '%' || p_search || '%'
         or d.project_name ilike '%' || p_search || '%'
         or d.due_person ilike '%' || p_search || '%');
$$;

-- Adds due_in / due_out totals (needed for opening balances). The return type
-- changes, so the old function is dropped first.
drop function public.transaction_summary(date, date, text, bigint, uuid, text, bigint);

create function public.transaction_summary(
  p_from date, p_to date,
  p_type text default null, p_account bigint default null,
  p_member uuid default null, p_search text default null,
  p_project bigint default null)
returns table (total bigint, income numeric, expense numeric, due_in numeric, due_out numeric)
language sql stable set search_path = public as $$
  select count(*),
         coalesce(sum(amount) filter (where type = 'Income'), 0),
         coalesce(sum(amount) filter (where type = 'Expense'), 0),
         coalesce(sum(amount) filter (where type = 'DueIn'), 0),
         coalesce(sum(amount) filter (where type = 'DueOut'), 0)
  from public.filtered_transactions(p_from, p_to, p_type, p_account, p_member, p_search, p_project);
$$;

revoke execute on function public.filtered_transactions, public.transaction_summary from anon;

-- Open receivable / payable = what is left on dues not marked settled.
create or replace function public.balance_summary()
returns jsonb
language sql stable set search_path = public as $$
  with s as (
    select
      coalesce((select sum(balance) from public.account_balances where is_active), 0) as balance,
      coalesce((select sum(outstanding) from public.due_balances where kind = 'Receivable' and not is_settled), 0) as receivable,
      coalesce((select sum(outstanding) from public.due_balances where kind = 'Payable' and not is_settled), 0) as payable)
  select jsonb_build_object(
    'balance', balance,
    'receivable', receivable,
    'payable', payable,
    'actual', balance + receivable - payable)
  from s;
$$;

commit;
