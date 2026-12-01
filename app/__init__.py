from importlib import import_module

from decouple import config
from flask import Flask
from flask_cors import CORS

flask_app = Flask(__name__, template_folder="../static", static_folder="../static")
flask_app.jinja_env.autoescape = True
flask_app.secret_key = config("SECRET_APP")
flask_app.json.sort_keys = False
CORS(flask_app)

import_module("app.routes")

if __name__ == "__main__":
    flask_app.run()
