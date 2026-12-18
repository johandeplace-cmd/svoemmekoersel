-- Familierne på holdet. Ret navnene og kør filen i Supabase → SQL Editor.
-- fast_dag: 0 = mandag, 2 = onsdag, 4 = fredag, null = ingen fast dag.
-- holdsport_navn skal stå som barnets navn i Holdsport (fornavn er nok, hvis det er unikt på holdet).
insert into familier (id, barn, foraeldre, holdsport_navn, fast_dag) values
  (1, 'Barn 1', 'Forælder og forælder', 'Barn 1', 0),
  (2, 'Barn 2', 'Forælder og forælder', 'Barn 2', 2),
  (3, 'Barn 3', 'Forælder og forælder', 'Barn 3', 4),
  (4, 'Barn 4', 'Forælder og forælder', 'Barn 4', null)
on conflict (id) do update set barn = excluded.barn, foraeldre = excluded.foraeldre,
  holdsport_navn = excluded.holdsport_navn, fast_dag = excluded.fast_dag;

-- Dig selv som admin. Resten af forældrene tilføjer du inde i appen.
insert into medlemmer (email, familie_id, navn, admin) values
  ('din@mail.dk', 1, 'Dit navn', true)
on conflict (email) do update set familie_id = excluded.familie_id, navn = excluded.navn, admin = true;
