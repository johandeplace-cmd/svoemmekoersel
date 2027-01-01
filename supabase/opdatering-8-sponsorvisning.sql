-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 8: Sponsorvisning
--  En side pr. barn, som familien kan dele med sponsorer via et link:
--  mål, resultater, opslag med billeder og kommende stævner.
--  Sponsorliste og beviser/medaljer ligger samme sted, men er kun synlige for familien selv.
--  Kør i Supabase → SQL Editor → ny fane → Run. Kan køres igen.
-- ═══════════════════════════════════════════════════════════════════

create table if not exists sponsor_sider (
  familie_id smallint primary key references familier(id) on delete cascade,
  token      text not null unique default replace(gen_random_uuid()::text, '-', ''),
  aktiv      boolean not null default false,          -- linket virker kun, når den er delt
  overskrift text not null default '',
  intro      text not null default '',
  opdateret  timestamptz not null default now()
);

create table if not exists sponsor_maal (
  id bigserial primary key,
  familie_id smallint not null references familier(id) on delete cascade,
  tekst text not null,
  naaet boolean not null default false,
  oprettet timestamptz not null default now()
);

create table if not exists sponsor_resultater (
  id bigserial primary key,
  familie_id smallint not null references familier(id) on delete cascade,
  dato date not null default current_date,
  staevne text not null default '',
  disciplin text not null default '',
  tid text not null default '',
  placering text not null default '',
  note text not null default '',
  oprettet timestamptz not null default now()
);

create table if not exists sponsor_opslag (
  id bigserial primary key,
  familie_id smallint not null references familier(id) on delete cascade,
  dato date not null default current_date,
  tekst text not null default '',
  billede text not null default '',
  oprettet timestamptz not null default now()
);

create table if not exists sponsor_beviser (
  id bigserial primary key,
  familie_id smallint not null references familier(id) on delete cascade,
  type text not null default 'medalje' check (type in ('medalje','staevnebevis','sponsorbevis','diplom','andet')),
  titel text not null default '',
  dato date not null default current_date,
  billede text not null default '',
  oprettet timestamptz not null default now()
);

create table if not exists sponsorer (
  id bigserial primary key,
  familie_id smallint not null references familier(id) on delete cascade,
  navn text not null,
  kontakt text not null default '',
  beloeb numeric(10,2),
  note text not null default '',
  oprettet timestamptz not null default now()
);

-- Hver familie ser og retter kun sit eget barn. Ingen andre, heller ikke admin.
-- Sponsorer og beviser kommer aldrig på den delte side.
do $$ declare t text; begin
  foreach t in array array['sponsor_sider','sponsor_maal','sponsor_resultater','sponsor_opslag','sponsor_beviser','sponsorer'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists laes on %I', t);
    execute format('create policy laes on %I for select to authenticated using (familie_id = min_familie())', t);
    execute format('drop policy if exists ret on %I', t);
    execute format('create policy ret on %I for all to authenticated using (familie_id = min_familie()) with check (familie_id = min_familie())', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('grant all on %I to service_role', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to authenticated, service_role;

-- Egen side (oprettes første gang).
create or replace function min_sponsor_side() returns sponsor_sider
language plpgsql security definer set search_path = public as $$
declare r sponsor_sider;
begin
  if min_familie() is null then raise exception 'Intet barn knyttet til dit login'; end if;
  insert into sponsor_sider (familie_id) values (min_familie()) on conflict do nothing;
  select * into r from sponsor_sider where familie_id = min_familie();
  return r;
end $$;

-- Nyt link: det gamle holder op med at virke.
create or replace function nyt_sponsor_link() returns sponsor_sider
language plpgsql security definer set search_path = public as $$
declare r sponsor_sider;
begin
  update sponsor_sider set token = replace(gen_random_uuid()::text, '-', ''), opdateret = now()
   where familie_id = min_familie() returning * into r;
  return r;
end $$;
grant execute on function min_sponsor_side, nyt_sponsor_link to authenticated;

-- Den delte side. Kan læses uden login, men kun med det rigtige link, og kun når siden er delt.
-- Viser barnets fornavn, mål, resultater, opslag og kommende stævner. Aldrig sponsorer, beviser eller forældre.
create or replace function sponsor_side(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when s.familie_id is null then null else jsonb_build_object(
    'barn', split_part(f.barn, ' ', 1),
    'overskrift', s.overskrift,
    'intro', s.intro,
    'maal', coalesce((select jsonb_agg(jsonb_build_object('tekst', tekst, 'naaet', naaet) order by naaet, id) from sponsor_maal where familie_id = s.familie_id), '[]'),
    'resultater', coalesce((select jsonb_agg(jsonb_build_object('dato', dato, 'staevne', staevne, 'disciplin', disciplin, 'tid', tid, 'placering', placering, 'note', note) order by dato desc, id desc) from sponsor_resultater where familie_id = s.familie_id), '[]'),
    'opslag', coalesce((select jsonb_agg(jsonb_build_object('dato', dato, 'tekst', tekst, 'billede', billede) order by dato desc, id desc) from (select * from sponsor_opslag where familie_id = s.familie_id order by dato desc, id desc limit 30) o), '[]'),
    'kommende', coalesce((select jsonb_agg(jsonb_build_object('navn', a.navn, 'start', a.start, 'sted', a.sted) order by a.start)
        from aktiviteter a
       where a.start > now() and not a.aflyst
         and exists (select 1 from staevner st where st.aktivitet_id = a.id)
         and exists (select 1 from deltagelse d where d.aktivitet_id = a.id and d.familie_id = s.familie_id
                       and coalesce(d.koersel, case d.holdsport_status when 1 then 'med' when 2 then 'ikke_med' end) = 'med')), '[]')
  ) end
  from (select 1) x
  left join sponsor_sider s on s.token = p_token and s.aktiv and length(p_token) >= 20
  left join familier f on f.id = s.familie_id $$;
grant execute on function sponsor_side(text) to anon, authenticated;

-- Billeder: en offentlig mappe i Supabase Storage. Hver familie må kun lægge billeder i sin egen undermappe.
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('sponsor', 'sponsor', true, 5242880, array['image/jpeg','image/png','image/webp'])
      on conflict (id) do update set public = true;
    drop policy if exists "sponsor egne billeder ind" on storage.objects;
    create policy "sponsor egne billeder ind" on storage.objects for insert to authenticated
      with check (bucket_id = 'sponsor' and (storage.foldername(name))[1] = min_familie()::text);
    drop policy if exists "sponsor egne billeder slet" on storage.objects;
    create policy "sponsor egne billeder slet" on storage.objects for delete to authenticated
      using (bucket_id = 'sponsor' and (storage.foldername(name))[1] = min_familie()::text);
  end if;
end $$;
