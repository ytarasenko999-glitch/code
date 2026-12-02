-- CODE · заявки на оплату через Telegram-бота
-- Запустити один раз у Supabase → SQL Editor → Run. Безпечно запускати повторно.

create table if not exists public.pay_orders (
  id text primary key,                         -- код заявки, напр. K7Q2MX
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  user_id uuid references auth.users on delete set null,
  email text,                                  -- email кабінету, на який підключаємо
  lang text default 'uk',
  plan text not null check (plan in ('plus','pro','pack')),
  period text check (period in ('m','y')),
  amount integer not null,
  status text not null default 'new' check (status in ('new','started','req_sent','need_email','receipt','review','done','rejected','cancelled')),
  tg_chat bigint,
  tg_user text,
  tg_name text,
  receipt_file text,
  receipt_type text,
  paid_until timestamptz,
  note text
);
create index if not exists pay_orders_chat on public.pay_orders(tg_chat, created_at desc);
create index if not exists pay_orders_status on public.pay_orders(status, created_at desc);
alter table public.pay_orders enable row level security;
drop policy if exists "orders admin" on public.pay_orders;
drop policy if exists "orders own read" on public.pay_orders;
-- бачить і змінює адмін; користувач бачить свої заявки; створює їх лише сервер (api/pay)
create policy "orders admin" on public.pay_orders for all using (public.is_admin()) with check (public.is_admin());
create policy "orders own read" on public.pay_orders for select using (auth.uid() = user_id);
