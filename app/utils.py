import csv
from calendar import monthrange
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from io import StringIO
from zoneinfo import ZoneInfo

TIMEZONE = ZoneInfo("Europe/Madrid")
UNCATEGORIZED = {"id": "unknown", "name": "Uncategorized"}
CSV_FIELDS = (
    "Number",
    "Description",
    "Date",
    "Category",
    "Account",
    "Cost",
    "Total",
    "Currency",
    "Average",
)
FORMULA_PREFIXES = tuple("=+-@\t\r\n\uff1d\uff0b\uff0d\uff20")


def set_dates(month: int | None = None, year: int | None = None):
    if month and (month < 1 or month > 12):
        raise ValueError("Selected month is not valid")
    if year and not 1000 <= year <= 9999:
        raise ValueError("Selected year is not valid")
    if not (month or year):
        return None, None, ""
    today = datetime.now(TIMEZONE)
    year = year or today.year
    dated_after = datetime(year, month or 1, 1, tzinfo=TIMEZONE)
    if dated_after.date() > today.date():
        raise ValueError("Selected date is about the future")
    last_month = month or 12
    last_day = monthrange(year, last_month)[1]
    dated_before = datetime(year, last_month, last_day, 23, 59, 59, tzinfo=TIMEZONE)
    return dated_after, dated_before, dated_after.strftime("_%m-%Y" if month else "_%Y")


def get_accounts(accounts: list):
    return sorted(
        (
            {"id": account["id"], "name": account["name"]}
            for account in accounts
            if not account["isBankSync"] and not account["archived"]
        ),
        key=lambda account: account["name"].lower(),
    )


def get_categories(categories: list):
    return [
        *({"id": category["id"], "name": category["name"]} for category in categories),
        UNCATEGORIZED,
    ]


def get_category(record: dict):
    return record.get("category") or UNCATEGORIZED


def csv_cell(value):
    if isinstance(value, str) and value.startswith(FORMULA_PREFIXES):
        return f"'{value}"
    return value


def generate_csv(table: list, days: int):
    buffer = StringIO()
    writer = csv.writer(buffer, delimiter=";", lineterminator="\n")
    writer.writerow(CSV_FIELDS)
    total = Decimal(0)
    for number, row in enumerate(table, 1):
        total += row["Cost"]
        cells = (
            number,
            row["Description"],
            date.fromisoformat(row["day"]).strftime("%d %B %Y"),
            row["Category"],
            row["Account"],
            row["Cost"],
            total,
            row["Currency"],
            "",
        )
        writer.writerow(map(csv_cell, cells))
    writer.writerow([""] * (len(CSV_FIELDS) - 1) + [number_to_decimal(total / days)])
    return buffer.getvalue()


def number_to_decimal(number):
    return Decimal(str(number)).quantize(Decimal("0.00"), rounding=ROUND_HALF_UP)


def average_days(start: datetime | None, end: datetime | None, records: list):
    if not start:
        first = datetime.fromisoformat(records[0]["recordDate"]).astimezone(TIMEZONE)
        last = datetime.fromisoformat(records[-1]["recordDate"]).astimezone(TIMEZONE)
        start = datetime(first.year, 1, 1, tzinfo=TIMEZONE)
        end = datetime(last.year, 12, 31, tzinfo=TIMEZONE)
    return max(1, (min(end, datetime.now(TIMEZONE)) - start).days + 1)


def generate_expense(records: list):
    df = []
    for record in records:
        category = get_category(record)
        moment = datetime.fromisoformat(record["recordDate"]).astimezone(TIMEZONE)
        currency = record["amount"]["currencyCode"]
        df.append(
            {
                "Description": record.get("note") or record.get("counterParty") or "",
                "Category": category["name"],
                "Account": record["accountName"],
                "Cost": number_to_decimal(abs(record["convertedAmount"]["value"])),
                "Currency": f"{currency} > EUR" if currency != "EUR" else currency,
                "categoryId": category["id"],
                "accountId": record["accountId"],
                "day": moment.date().isoformat(),
            }
        )
    return df
