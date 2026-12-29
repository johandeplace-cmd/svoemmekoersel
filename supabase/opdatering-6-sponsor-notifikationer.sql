-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 6: Sponsorkonto og notifikationer
--  Kør i Supabase → SQL Editor → ny fane → Run. Kan køres igen.
-- ═══════════════════════════════════════════════════════════════════

-- ── Sponsorkonto ─────────────────────────────────────────────────────
-- Indbetalinger og udbetalinger pr. barn. Saldoen er summen.
-- Admin taster. Hver familie ser kun sit eget barn.
create table if not exists sponsor_posteringer (
  id         bigserial primary key,
  familie_id smallint not null references familier(id) on delete cascade,
  dato       date not null default current_date,
  beloeb     numeric(10,2) not null,          -- plus = ind på kontoen, minus = brugt
  tekst      text not null default '',
  af         text not null default '',
  oprettet   timestamptz not null default now()
);
create index if not exists sponsor_familie on sponsor_posteringer (familie_id, dato);

alter table sponsor_posteringer enable row level security;
drop policy if exists laes on sponsor_posteringer;
create policy laes on sponsor_posteringer for select to authenticated
  using (er_admin() or familie_id = min_familie());
drop policy if exists admin_ret on sponsor_posteringer;
create policy admin_ret on sponsor_posteringer for all to authenticated
  using (er_admin()) with check (er_admin());
grant select, insert, update, delete on sponsor_posteringer to authenticated;
grant all on sponsor_posteringer to service_role;

-- ── Notifikationer ───────────────────────────────────────────────────
-- Laves automatisk, når nogen tager en ledig eller udbudt tur.
create table if not exists notifikationer (
  id           bigserial primary key,
  familie_id   smallint not null references familier(id) on delete cascade,
  aktivitet_id bigint references aktiviteter(id) on delete cascade,
  tekst        text not null,
  laest        boolean not null default false,
  oprettet     timestamptz not null default now()
);
create index if not exists notifikationer_familie on notifikationer (familie_id, oprettet desc);

alter table notifikationer enable row level security;
drop policy if exists laes on notifikationer;
create policy laes on notifikationer for select to authenticated using (familie_id = min_familie());
grant select on notifikationer to authenticated;
grant all on notifikationer to service_role;

create or replace function laes_notifikationer() returns void
language sql security definer set search_path = public as $$
  update notifikationer set laest = true where familie_id = min_familie() and not laest $$;
grant execute on function laes_notifikationer to authenticated;

create or replace function tur_taget_notifikation() returns trigger
language plpgsql security definer set search_path = public as $$
declare a aktiviteter; hvem text; hvad text; dage text[] := array['mandag','tirsdag','onsdag','torsdag','fredag','lørdag','søndag'];
begin
  if not (new.status = 'tildelt' and old.status in ('aaben','udbudt')) then return new; end if;
  select * into a from aktiviteter where id = new.aktivitet_id;
  select barn || 's familie' into hvem from familier where id = new.familie_id;
  hvad := case new.retning when 'ud' then 'udturen' when 'hjem' then 'hjemturen' else 'turen' end
       || ' til ' || lower(a.navn) || ' ' || dage[extract(isodow from a.start at time zone 'Europe/Copenhagen')::int]
       || ' ' || to_char(a.start at time zone 'Europe/Copenhagen', 'FMDD/FMMM "kl." HH24:MI');
  insert into notifikationer (familie_id, aktivitet_id, tekst)
  select f.id, new.aktivitet_id,
         case when f.id = old.udbudt_af then hvem || ' har taget ' || hvad || ', som I udbød.'
              else hvem || ' kører ' || hvad || '.' end
    from familier f
   where f.id <> new.familie_id
     and exists (select 1 from medlemmer m where m.familie_id = f.id and m.adgang_koersel);
  -- Ryd op: behold de seneste 60 dage.
  delete from notifikationer where oprettet < now() - interval '60 days';
  return new;
end $$;

drop trigger if exists tur_taget on ture;
create trigger tur_taget after update on ture for each row execute function tur_taget_notifikation();

grant usage, select on all sequences in schema public to authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table notifikationer; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table sponsor_posteringer; exception when duplicate_object then null; end;
  end if;
end $$;
