from flask import (
    flash,
    get_flashed_messages,
    redirect,
    render_template,
    request,
    session,
    url_for,
)

from app import flask_app

from .auth import (
    check_password,
    forget_failed_logins,
    login_blocked,
    login_required,
    record_failed_login,
    sign_in,
    signed_in_user,
)
from .data import WalletError, data_accounts, data_categories, data_expenses
from .utils import TIMEZONE


@flask_app.route("/")
def index():
    flashed = dict(get_flashed_messages(with_categories=True))
    return render_template(
        "index.jinja",
        signed_in=signed_in_user() is not None,
        login_error=flashed.get("error"),
        username=flashed.get("username"),
        time_zone=TIMEZONE.key,
    )


@flask_app.route("/login", methods=["POST"])
def login():
    username = request.form.get("username")
    password = request.form.get("password")
    if not login_blocked(username) and check_password(username, password):
        forget_failed_logins(username)
        sign_in(username)
        return redirect(url_for("index"))
    record_failed_login(username)
    flash("Invalid credentials", "error")
    flash(username or "", "username")
    return redirect(url_for("index"))


@flask_app.route("/logout", methods=["POST"])
@login_required
def logout():
    session.clear()
    return redirect(url_for("index"))


@flask_app.errorhandler(WalletError)
def wallet_error(error):
    return {"error": str(error)}, error.status


@flask_app.route("/accounts", methods=["GET"])
@login_required
def accounts():
    return data_accounts()


@flask_app.route("/categories", methods=["GET"])
@login_required
def categories():
    return data_categories()


@flask_app.route("/expenses", methods=["POST"])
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
