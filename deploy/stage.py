"""Serve the unified SPA shell, SystemJS remote modules, and pilot API under one origin."""

from pathlib import Path

from fastapi.responses import FileResponse, JSONResponse
from starlette.staticfiles import StaticFiles

from server.app import create_app as create_api


def create_app():
    app = create_api()
    site_dir = (Path(__file__).parent / "site").resolve()
    index_file = site_dir / "index.html"

    for static_prefix in ("assets", "modules", "vendor"):
        subdir = site_dir / static_prefix
        if subdir.is_dir():
            app.mount(f"/{static_prefix}", StaticFiles(directory=subdir), name=static_prefix)

    @app.get("/{full_path:path}")
    def spa_fallback(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            return JSONResponse({"detail": "Не найдено."}, status_code=404)
        candidate = (site_dir / full_path).resolve()
        try:
            candidate.relative_to(site_dir)
        except ValueError:
            return JSONResponse({"detail": "Недопустимый путь."}, status_code=400)
        if candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(index_file)

    return app
