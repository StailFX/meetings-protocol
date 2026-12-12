"""PostgreSQL storage for the protocol editor and its LangGraph checkpoints."""

from contextlib import contextmanager

import psycopg
from langgraph.checkpoint.postgres import PostgresSaver

from . import imported_meetings as imports
from .auth import setup_schema
from .store import Store


class PostgresStore(Store):
    saver = PostgresSaver
    list_order = "position"

    def __init__(self, dsn):
        self.dsn = dsn
        with self.connect() as db:
            # Schema bootstrap spans autocommit migrations (concurrent indexes).
            # The session lock covers both schemas and is released on close.
            db.execute("SELECT pg_advisory_lock(18199, hashtext(current_schema()))")
            with db.transaction():
                db.execute("""
                    CREATE TABLE IF NOT EXISTS runs (
                        id TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS receipts (
                        owner TEXT NOT NULL, key BYTEA NOT NULL, fingerprint TEXT NOT NULL,
                        result TEXT, lease TEXT, expires DOUBLE PRECISION, PRIMARY KEY (owner, key)
                    );
                    CREATE TABLE IF NOT EXISTS tasks (
                        id TEXT PRIMARY KEY, owner TEXT NOT NULL, run_id TEXT, proposal_id TEXT,
                        data TEXT NOT NULL, position BIGINT GENERATED ALWAYS AS IDENTITY,
                        UNIQUE (run_id, proposal_id)
                    );
                    CREATE TABLE IF NOT EXISTS questions (
                        id TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL,
                        position BIGINT GENERATED ALWAYS AS IDENTITY
                    );
                    CREATE TABLE IF NOT EXISTS agendas (
                        id TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL,
                        position BIGINT GENERATED ALWAYS AS IDENTITY
                    );
                    CREATE TABLE IF NOT EXISTS publications (
                        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, owner TEXT NOT NULL,
                        snapshot TEXT NOT NULL
                    );
                """)
                db.execute(imports.SCHEMA)
                setup_schema(self, db)
            PostgresSaver(db).setup()

    def connect(self):
        db = psycopg.connect(self.dsn, autocommit=True, connect_timeout=5)
        try:
            db.execute("SET statement_timeout = '5s'")
            db.execute("SET lock_timeout = '5s'")
        except Exception:
            db.close()
            raise
        return db

    @staticmethod
    def request_key(value):
        # PostgreSQL text rejects NUL, which SQLite can store in request IDs.
        return value.encode("utf-8")

    @staticmethod
    def execute(db, statement, params):
        # Shared domain statements use DB-API qmark placeholders. Bound data
        # always travels separately; only these fixed SQL templates are adapted.
        return db.execute(statement.replace("?", "%s"), params)

    @contextmanager
    def transaction(self, owner):
        with self.connect() as db, db.transaction():
            # Serialize requests for a single owner before reading receipts or
            # revisions, including the first claim when no receipt row exists.
            db.execute(
                "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (owner,)
            )
            yield db
