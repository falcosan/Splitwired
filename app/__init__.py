from importlib import import_module
from os import environ

from flask import Flask

flask_app = Flask(__name__, template_folder="../static", static_folder="../static")
flask_app.jinja_env.autoescape = True
flask_app.secret_key = environ["SECRET_APP"]
flask_app.config.update(SESSION_COOKIE_SECURE=True, SESSION_COOKIE_SAMESITE="Lax")

import_module("app.routes")
