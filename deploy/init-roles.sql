-- Database roles of organizer, run as the postgres superuser inside organizer-db, in two phases
-- (the group roles organizer_app, organizer_auth and organizer_collab are created by the baseline
-- migration, so the login roles can only be granted after the first migrate):
--
--   1. before the first migrate (owner role and database):
--      docker exec -i organizer-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--        -v logins=false -v owner_password="$OWNER_PW" < init-roles.sql
--   2. docker compose --profile tools run --rm migrate   (applies 0001_baseline as organizer_owner)
--   3. after it (login roles of the API and collab):
--      docker exec -i organizer-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 \
--        -v logins=true -v api_password="$API_PW" -v collab_password="$COLLAB_PW" < init-roles.sql
\set ON_ERROR_STOP on

\if :logins
  -- The API login: members of organizer_app and organizer_auth without inheriting their privileges
  -- (the API switches with set local role, ADR-009).
  create role organizer_api login password :'api_password';
  grant organizer_app, organizer_auth to organizer_api with inherit false;
  -- The co-editing server's login (ADR-018).
  create role organizer_collab_login login password :'collab_password';
  grant organizer_collab to organizer_collab_login;
  grant connect on database organizer to organizer_api, organizer_collab_login;
\else
  -- Owns the database and every schema object (M5); runs the migrations. CREATEROLE because the
  -- baseline creates the group roles; citext and pg_trgm are trusted extensions (the database owner
  -- may create them).
  create role organizer_owner login createrole password :'owner_password';
  create database organizer owner organizer_owner;
  revoke all on database organizer from public;
\endif
