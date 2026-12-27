-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 4: Camp (kun for holdledere)
--  Kør hele filen i Supabase → SQL Editor → New query → Run.
--  Kræver opdatering 3. Kan køres igen uden at miste data.
-- ═══════════════════════════════════════════════════════════════════

create table if not exists camps (
  id            bigserial primary key,
  aktivitet_id  bigint unique references aktiviteter(id) on delete set null,
  navn          text not null,
  start         timestamptz,
  slut          timestamptz,
  sted          text not null default '',
  info          text not null default '',
  opdateret     timestamptz not null default now()
);

create table if not exists camp_boern (
  id              bigserial primary key,
  camp_id         bigint not null references camps(id) on delete cascade,
  navn            text not null,
  holdsport_id    bigint,
  status          smallint,                   -- 1 tilmeldt, 2 frameldt, null ukendt
  foraelder_navn  text not null default '',
  foraelder_tlf   text not null default '',
  allergier       text not null default '',
  medicin         text not null default '',
  hensyn          text not null default '',
  vaerelse        text not null default '',
  unique (camp_id, navn)
);

create table if not exists camp_program (
  id       bigserial primary key,
  camp_id  bigint not null references camps(id) on delete cascade,
  start    timestamptz not null,
  slut     timestamptz,
  titel    text not null,
  sted     text not null default '',
  note     text not null default ''
);

create table if not exists camp_taelling (
  id        bigserial primary key,
  camp_id   bigint not null references camps(id) on delete cascade,
  navn      text not null,
  oprettet  timestamptz not null default now(),
  af        text not null default ''
);

create table if not exists camp_tjek (
  taelling_id  bigint not null references camp_taelling(id) on delete cascade,
  barn_id      bigint not null references camp_boern(id) on delete cascade,
  af           text not null default '',
  tid          timestamptz not null default now(),
  primary key (taelling_id, barn_id)
);

create table if not exists camp_pakkeliste (
  id        bigserial primary key,
  camp_id   bigint not null references camps(id) on delete cascade,
  tekst     text not null,
  sortering int not null default 0
);

create table if not exists camp_pakket (
  punkt_id  bigint not null references camp_pakkeliste(id) on delete cascade,
  barn_id   bigint not null references camp_boern(id) on delete cascade,
  primary key (punkt_id, barn_id)
);

-- Kun holdledere (og admin) kan se og ændre noget om campen.
do $$ declare t text; begin
  foreach t in array array['camps','camp_boern','camp_program','camp_taelling','camp_tjek','camp_pakkeliste','camp_pakket'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists holdleder on %I', t);
    execute format('create policy holdleder on %I for all to authenticated using (er_holdleder()) with check (er_holdleder())', t);
    execute format('revoke all on %I from anon', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('grant all on %I to service_role', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table camp_tjek; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table camp_pakket; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table camp_taelling; exception when duplicate_object then null; end;
  end if;
end $$;

-- ── Løbsprogram fra stævnets invitation ─────────────────────────
alter table staevner add column if not exists program jsonb not null default '[]';

create or replace function gem_program(p_staevne bigint, p_program jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_holdleder() then raise exception 'Kun holdledere'; end if;
  update staevner set program = coalesce(p_program, '[]'), opdateret = now() where id = p_staevne;
  -- Udfyld disciplin på løb, der mangler den.
  update staevne_loeb l set disciplin = p.d
    from (select (x->>'nr')::int nr, x->>'disciplin' d from jsonb_array_elements(p_program) x) p
   where l.staevne_id = p_staevne and l.loeb_nr = p.nr and coalesce(l.disciplin,'') = '';
end $$;
revoke execute on function gem_program from anon, public;
grant execute on function gem_program to authenticated;
