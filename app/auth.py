from functools import wraps
from hmac import compare_digest, digest
from threading import Lock
from time import monotonic

from flask import current_app, redirect, session, url_for

from .enums import USERS

LOGIN_ATTEMPTS = 5
LOGIN_WINDOW_SECONDS = 15 * 60

failed_logins: dict[str, tuple[int, float]] = {}
failed_logins_lock = Lock()


def check_password(username, password):
    user = USERS.get(username)
    return user is not None and compare_digest(
        user["password"].encode(), (password or "").encode()
    )


def session_key(user):
    secret = current_app.secret_key.encode()
    return digest(secret, user["password"].encode(), "sha256").hex()


def sign_in(username):
    session.clear()
    session["user"] = username
    session["key"] = session_key(USERS[username])


def signed_in_user():
    user = USERS.get(session.get("user"))
    if user and compare_digest(session.get("key", ""), session_key(user)):
        return user
    return None


def login_required(view):
    @wraps(view)
    def wrapped(**kwargs):
        if signed_in_user() is None:
            return redirect(url_for("index"))
        return view(**kwargs)

    return wrapped


def login_blocked(username: str):
    count, start = failed_logins.get(username, (0, 0.0))
    return count >= LOGIN_ATTEMPTS and monotonic() - start < LOGIN_WINDOW_SECONDS


def record_failed_login(username: str):
    if username not in USERS:
        return
    now = monotonic()
    with failed_logins_lock:
        count, start = failed_logins.get(username, (0, now))
        if now - start >= LOGIN_WINDOW_SECONDS:
            count, start = 0, now
        failed_logins[username] = (count + 1, start)


def forget_failed_logins(username: str):
    with failed_logins_lock:
        failed_logins.pop(username, None)
