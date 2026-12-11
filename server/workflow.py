"""Resumable editor step. Domain data lives in runs; checkpoint and receipt commit together."""

from contextlib import contextmanager, closing
from typing import TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt


class ReviewState(TypedDict):
    runId: str
    revision: int
    phase: str


class TransactionSaver(SqliteSaver):
    @contextmanager
    def cursor(self, transaction=True):
        # The outer Store owns BEGIN/COMMIT/ROLLBACK. LangGraph can write from
        # its executor thread, so share this request's connection under the saver lock.
        with self.lock, closing(self.conn.cursor()) as cursor:
            if not self.conn.in_transaction:
                raise RuntimeError(
                    "Graph checkpoint requires an active domain transaction"
                )
            yield cursor


def setup_checkpoints(db):
    # SqliteSaver.setup runs executescript (implicit COMMIT), only at startup.
    SqliteSaver(db).setup()


def review_state(run):
    return {k: run[k] for k in ("runId", "revision", "phase")}


def review_graph(saver, apply_command):
    def wait_for_editor(state):
        command = interrupt(dict(state))
        return apply_command(command)

    def next_step(state):
        return END if state["phase"] == "published" else "editor"

    graph = StateGraph(ReviewState)
    graph.add_node("editor", wait_for_editor)
    graph.add_conditional_edges(START, next_step)
    graph.add_conditional_edges("editor", next_step)
    return graph.compile(checkpointer=saver)


def drive_review(db, run, command=None, apply_command=None):
    state = review_state(run)
    saver = TransactionSaver(db)
    config = {"configurable": {"thread_id": run["runId"]}}
    graph = review_graph(saver, apply_command)
    # Pre-checkpoint drafts can be adopted at their current revision.
    if saver.get_tuple(config) is None:
        graph.invoke(state, config=config, durability="sync")

    if command is not None:
        snapshot = graph.get_state(config)
        if snapshot.values != state or not snapshot.interrupts:
            raise RuntimeError("Checkpoint does not match the stored editor step")
        graph.invoke(Command(resume=command), config=config, durability="sync")
