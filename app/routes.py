import os

from flask import (
    flash,
    get_flashed_messages,
    redirect,
    render_template,
    request,
    send_from_directory,
    url_for,
)
from flask_cors import cross_origin
from flask_login import login_required, login_user, logout_user

from app import flask_app

from .auth import Authentication
from .data import WalletError, data_accounts, data_expenses
from .enums import enums_folders
from .utils import set_files

output_folder = enums_folders.get_folder_prop("output", "value")


@flask_app.route("/")
@cross_origin()
def index():
    flashed = dict(get_flashed_messages(with_categories=True))
    return render_template(
        "index.jinja",
        login_error=flashed.get("error"),
        username=flashed.get("username"),
    )


@flask_app.route("/login", methods=["POST"])
@cross_origin()
def login():
    username = request.form.get("username")
    password = request.form.get("password")
    if Authentication.check(username, password):
        login_user(Authentication(username))
    else:
        flash("Invalid credentials", "error")
        flash(username or "", "username")
    return redirect(url_for("index"))


@flask_app.route("/logout", methods=["POST"])
@cross_origin()
@login_required
def logout():
    logout_user()
    return redirect(url_for("index"))


@flask_app.route("/sw.js")
@cross_origin()
@login_required
def sw():
    return flask_app.send_static_file("sw.js")


@flask_app.errorhandler(WalletError)
def wallet_error(error):
    return {"error": str(error)}, error.status


@flask_app.route("/accounts", methods=["GET"])
@cross_origin()
@login_required
def accounts():
    return data_accounts()


@flask_app.route("/expenses", methods=["POST"])
@cross_origin()
@login_required
def expenses():
    parameter = request.get_json()
    if not isinstance(parameter, dict):
        return {"error": "Request body must be a JSON object"}, 400
    csv = parameter.get("csv") is True
    year = parameter.get("year", None)
    month = parameter.get("month", None)
    account = parameter.get("account", None)
    category = parameter.get("category", None)
    return data_expenses(
        csv=csv,
        year=year,
        month=month,
        account=account,
        category=category,
    )


@flask_app.route("/download")
@cross_origin()
@login_required
def download():
    if os.path.isdir(output_folder):
        raw_files = os.listdir(output_folder)
        csv_files = [f for f in raw_files if f.endswith(".csv") and "_downloaded_" in f]
        files = set_files(csv_files)
    else:
        files = []
    return render_template("templates/download.jinja", files=files)


@flask_app.route("/download/<filename>")
@cross_origin()
@login_required
def download_file(filename):
    return send_from_directory(output_folder, filename)
