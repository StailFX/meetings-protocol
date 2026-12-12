"""Offline copy of F2 domain rows between SQLite and PostgreSQL.

Stop writers on both stores. Use a fresh destination. Checkpoints are local to
each engine; the editor adopts the imported run's revision on its next edit.
"""

import argparse
import hashlib
import json
import os
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

import psycopg

from .store import Store

# Identity/rowid supplies board order only. Copy in that order and let the
# destination generate fresh positions, so its next insert sorts after the import.
TABLES = {
    "runs": ("id", "owner", "data"),
    "receipts": ("owner", "key", "fingerprint", "result", "lease", "expires"),
    "tasks": ("id", "owner", "run_id", "proposal_id", "data"),
    "questions": ("id", "owner", "data"),
    "agendas": ("id", "owner", "data"),
    "imported_revisions": ("id", "owner", "meeting_id", "revision", "summary", "data"),
    "publications": ("id", "run_id", "owner", "snapshot"),
    # Accounts (v1.3.0). Parents before children for PostgreSQL foreign keys.
    # login_failures is transient and is not copied.
    "users": ("id", "email", "password_hash", "name", "created_at"),
    "teams": ("id", "name", "created_at"),
    "memberships": ("team_id", "user_id", "role", "created_at"),
    "invites": ("token_hash", "team_id", "role", "email", "expires_at", "used_at",
                "created_by", "created_at"),
    "auth_sessions": ("token_hash", "user_id", "team_id", "expires_at", "created_at"),
}
KEYS = {"memberships": ("team_id", "user_id"), "invites": ("token_hash",),
        "auth_sessions": ("token_hash",)}


@contextmanager
def source_connection(path, dsn, postgres):
    if postgres:
        with psycopg.connect(dsn) as db:
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            db.execute("SET LOCAL statement_timeout = '5s'")
            db.execute("SET LOCAL lock_timeout = '5s'")
            yield db
    else:
        uri = Path(path).resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True, timeout=5)) as db:
            db.execute("BEGIN")
            yield db


@contextmanager
def destination_connection(path, dsn, postgres):
    if postgres:
        from .pg_store import PostgresStore

        store = PostgresStore(dsn)
        with store.connect() as db, db.transaction():
            # Exclude simultaneous imports and writes even when the target is empty.
            tables = [*TABLES, "checkpoints", "checkpoint_writes", "checkpoint_blobs"]
            db.execute(f"LOCK TABLE {', '.join(tables)} IN EXCLUSIVE MODE")
            ensure_empty(db, tables)
            yield db
    else:
        store = Store(path)
        with closing(store.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            ensure_empty(db, [*TABLES, "checkpoints", "writes"])
            yield db


def ensure_empty(db, tables):
    for table in tables:
        if db.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone():
            raise ValueError(f"Destination must be empty (found records in {table}).")


def read_batches(db, table, columns):
    postgres = isinstance(db, psycopg.Connection)
    if table in ("tasks", "questions"):
        order = "position" if postgres else "rowid"
    elif table == "receipts":
        order = (
            'owner COLLATE "C", key'
            if postgres
            else "owner COLLATE BINARY, key COLLATE BINARY"
        )
    else:
        collation = '"C"' if postgres else "BINARY"
        order = ", ".join(f"{key} COLLATE {collation}" for key in KEYS.get(table, ("id",)))
    # A server-side cursor keeps large PostgreSQL tables off the client's heap.
    cursor = db.cursor(name="domain_scan") if postgres else db.cursor()
    with closing(cursor):
        cursor.execute(f"SELECT {', '.join(columns)} FROM {table} ORDER BY {order}")
        while batch := cursor.fetchmany(128):
            if postgres and table == "receipts":
                batch = [
                    (owner, key.decode("utf-8"), *rest) for owner, key, *rest in batch
                ]
            yield batch


def update_digest(digest, batch):
    for row in batch:
        digest.update(
            json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode()
        )
        digest.update(b"\n")


def migrate(direction, sqlite_path, dsn):
    if direction not in ("to-postgres", "to-sqlite"):
        raise ValueError("Choose to-postgres or to-sqlite.")
    if not dsn:
        raise ValueError("Set REPLICA_DATABASE_URL to the project's PostgreSQL DSN.")
    to_pg = direction == "to-postgres"
    counts = {}
    with (
        source_connection(sqlite_path, dsn, not to_pg) as source,
        destination_connection(sqlite_path, dsn, to_pg) as target,
    ):
        for table, columns in TABLES.items():
            if table == "imported_revisions":
                # Pre-intake releases have no import table. Keep their source read-only.
                exists = (source.execute("SELECT to_regclass('imported_revisions')").fetchone()[0]
                          if not to_pg else source.execute(
                              "SELECT name FROM sqlite_master WHERE type='table' AND name='imported_revisions'"
                          ).fetchone())
                if not exists:
                    counts[table] = 0
                    continue
            markers = ", ".join(["%s" if to_pg else "?"] * len(columns))
            insert = (
                f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({markers})"
            )
            original, copied = hashlib.sha256(), hashlib.sha256()
            count = 0
            with closing(target.cursor()) as writer:
                for batch in read_batches(source, table, columns):
                    rows = batch
                    if to_pg and table == "receipts":
                        rows = [
                            (owner, key.encode("utf-8"), *rest)
                            for owner, key, *rest in batch
                        ]
                    writer.executemany(insert, rows)
                    update_digest(original, batch)
                    count += len(batch)
            for batch in read_batches(target, table, columns):
                update_digest(copied, batch)
            if original.digest() != copied.digest():
                raise ValueError(f"Verification failed for {table}.")
            counts[table] = count
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("direction", choices=("to-postgres", "to-sqlite"))
    parser.add_argument(
        "--sqlite", type=Path, required=True, help="SQLite database path"
    )
    args = parser.parse_args()
    try:
        counts = migrate(
            args.direction, args.sqlite, os.environ.get("REPLICA_DATABASE_URL")
        )
    except ValueError as exc:
        parser.exit(1, f"{exc}\n")
    except (psycopg.Error, sqlite3.Error) as exc:
        # Database exceptions can include a connection string or an entire row.
        parser.exit(
            1,
            f"Transfer failed ({type(exc).__name__}). Check database access, schema and permissions.\n",
        )
    print(json.dumps(counts))


if __name__ == "__main__":
    main()
