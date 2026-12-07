"""Titik masuk WSGI untuk hosting (gunicorn / PythonAnywhere / dll)."""
from app import app

application = app  # nama yang dicari PythonAnywhere
