import json
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .auth import signed_in_user
from .utils import (
    TIMEZONE,
    average_days,
    generate_csv,
    generate_expense,
    get_accounts,
    get_categories,
    get_category,
    set_dates,
)

API_URL = "https://rest.budgetbakers.com/wallet/v1/api"
PAGE_SIZE = 200
PAGE_WORKERS = 8
LOAD_ATTEMPTS = 2
TIMEOUT_SECONDS = 30
RATE_LIMIT_RETRIES = 3
RATE_LIMIT_MAX_WAIT_SECONDS = 5
ALL_TIME = "gte.1970-01-01"
DATE_FORMAT = "%Y-%m-%dT%H:%M:%SZ"


class WalletError(Exception):
    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.status = status


def wallet_get(path: str, params: dict, token: str):
    request = Request(
        f"{API_URL}/{path}?{urlencode(params, doseq=True)}",
        headers={
            "Accept": "application/json",
            "Authorization": f"Bearer {token}",
        },
    )
    for attempt in range(RATE_LIMIT_RETRIES + 1):
        try:
            with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                return json.load(response)
        except ValueError as error:
            raise WalletError("Wallet API: invalid response", 502) from error
        except HTTPError as error:
            retry_after = error.headers.get("Retry-After") or ""
            if (
                error.code == 429
                and attempt < RATE_LIMIT_RETRIES
                and retry_after.isdigit()
                and int(retry_after) <= RATE_LIMIT_MAX_WAIT_SECONDS
            ):
                time.sleep(int(retry_after))
                continue
            body = error.read().decode(errors="replace")
            try:
                message = json.loads(body)["error"]
            except ValueError, KeyError, TypeError:
                message = body or error.reason
            if retry_after:
                message = f"{message} (retry in {retry_after} s)"
            raise WalletError(f"Wallet API: {message}", error.code) from error
        except (OSError, HTTPException) as error:
            raise WalletError(f"Wallet API unreachable: {error}", 502) from error


def wallet_list(path: str, params: dict):
    token = signed_in_user()["token"]
    if not token:
        raise WalletError("Wallet API: no token configured for this user", 401)

    def fetch(offset: int):
        page = wallet_get(
            path,
            {**params, "limit": PAGE_SIZE, "offset": offset, "withTotal": "true"},
            token,
        )
        if (
            not isinstance(page, dict)
            or not isinstance(page.get(path), list)
            or not isinstance(page.get("total"), int)
        ):
            raise WalletError("Wallet API: invalid response", 502)
        return page

    for _ in range(LOAD_ATTEMPTS):
        first = fetch(0)
        pool = ThreadPoolExecutor(PAGE_WORKERS)
        try:
            rest = list(pool.map(fetch, range(PAGE_SIZE, first["total"], PAGE_SIZE)))
        finally:
            pool.shutdown(cancel_futures=True)
        pages = (first, *rest)
        if all(page["total"] == first["total"] for page in rest):
            return list(
                {item["id"]: item for page in pages for item in page[path]}.values()
            )
    raise WalletError("Wallet API: records changed while loading, try again", 503)


def slug(name: str):
    return name.replace("/", "").replace(" ", "_")


def wallet_date(moment: datetime):
    return moment.astimezone(UTC).strftime(DATE_FORMAT)


def data_accounts():
    return get_accounts(wallet_list("accounts", {}))


def data_categories():
    return get_categories(wallet_list("categories", {}))


def data_expenses(
    csv: bool = False,
    year: int | str | None = None,
    month: int | str | None = None,
    account: str | None = None,
    category: str | None = None,
):
    try:
        year = int(year) if year else None
        month = int(month) if month else None
    except TypeError, ValueError, OverflowError:
        return {"error": "Selected period is not valid"}, 400
    try:
        dated_after, dated_before, dated_name = set_dates(month, year)
    except ValueError as error:
        return {"error": str(error)}, 400
    if not account or not isinstance(account, str):
        return {"error": "Select an account"}, 400
    params = {
        "recordType": "expense",
        "convertTo": "EUR",
        "sortBy": "+recordDate",
        "accountId": account,
        "recordDate": [
            f"gte.{wallet_date(dated_after)}",
            f"lt.{wallet_date(dated_before + timedelta(seconds=1))}",
        ]
        if dated_after
        else ALL_TIME,
    }
    records = [
        record
        for record in wallet_list("records", params)
        if record["recordState"] != "void"
    ]
    days = (
        average_days(dated_after, dated_before, records)
        if dated_after or records
        else None
    )
    if category:
        records = [
            record for record in records if get_category(record)["id"] == category
        ]
    for record in records:
        if "value" not in record["convertedAmount"]:
            error = record["convertedAmount"].get("error", "no EUR rate")
            raise WalletError(f"Wallet API: {error}", 502)
    table = generate_expense(records)
    if not csv:
        return {"table": table, "days": days}
    if not table:
        return {"error": "No expenses to export"}, 404
    filename = f"{signed_in_user()['filepath']}_{slug(records[0]['accountName'])}"
    if category:
        filename = f"{filename}_{slug(get_category(records[0])['name'])}"
    today = datetime.now(TIMEZONE).strftime("%d-%m-%Y")
    return {
        "filename": f"{filename}{dated_name}_downloaded_{today}.csv".lower(),
        "csv": generate_csv(table, days),
    }
