from os import environ

USERS = {
    environ["USERNAME_DAN_USER"]: {
        "password": environ["PASSWORD_DAN_USER"],
        "token": environ["WALLET_TOKEN"],
        "filepath": "dd",
    },
    environ["USERNAME_AGO_USER"]: {
        "password": environ["PASSWORD_AGO_USER"],
        "token": environ.get("WALLET_TOKEN_AGO_USER", ""),
        "filepath": "ago",
    },
}
