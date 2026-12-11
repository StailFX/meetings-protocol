"""Serve the built editor and board under the same origin as the pilot API."""

from pathlib import Path

from starlette.staticfiles import StaticFiles

from server.app import create_app as create_api


def create_app():
    app = create_api()
    app.mount("/", StaticFiles(directory=Path(__file__).parent / "site", html=True))
    return app
