"""Database helpers in the shape oauth.py expects (db(), get(), put()), on library.db."""
import json
from contextlib import contextmanager

SCHEMA = """
create table if not exists settings(key text primary key, value text);
create table if not exists oauth_clients(client_id text primary key, kind text not null, name text, redirect_uris text not null,
  created real not null, fetched real, last_used real);
create table if not exists oauth_codes(code_hash text primary key, client_id text not null, redirect_uri text not null,
  challenge text not null, scope text, resource text not null, expires real not null, grant_id text);
create table if not exists oauth_tokens(token_hash text primary key, kind text not null, grant_id text not null, client_id text not null,
  scope text, resource text not null, generation text not null, created real not null, expires real not null, last_used real);
create index if not exists oauth_tokens_grant on oauth_tokens(grant_id);
create table if not exists oauth_grants(grant_id text primary key, client_id text not null, approved_at real not null, ip text, user_agent text);
"""


def init(c) -> None:
    c.executescript(SCHEMA)


@contextmanager
def db():
    from .app import db as connect
    con = connect()
    try:
        yield con
        con.commit()
    finally:
        con.close()


def get(con, key, default=None):
    row = con.execute("select value from settings where key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else default


def put(con, key, value) -> None:
    con.execute("insert into settings(key, value) values(?,?) on conflict(key) do update set value=excluded.value", (key, json.dumps(value)))
    con.commit()
