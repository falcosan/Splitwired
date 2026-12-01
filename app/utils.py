from calendar import monthrange
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from json import dumps, loads
from zoneinfo import ZoneInfo

import pandas as pd

from .enums import enums_folders

TIMEZONE = ZoneInfo("Europe/Madrid")
UNCATEGORIZED = {"id": "unknown", "name": "Uncategorized"}
DEFAULT_ACCOUNT = "Personal"


def serializer(data, to_json=False):
    def convert_to_dict(data):
        if hasattr(data, "__dict__"):
            return data.__dict__

    result = dumps(data, default=convert_to_dict)
    return loads(result) if to_json else result


def set_dates(month: int | None = None, year: int | None = None):
    if month and (month < 1 or month > 12):
        raise ValueError("Selected month is not valid")
    if year and len(str(year)) != 4:
        raise ValueError("Selected year is not valid")
    today = datetime.now(TIMEZONE)
    dated_after = (
        datetime(year or today.year, month or 1, 1, tzinfo=TIMEZONE)
        if month or year
        else None
    )
    dated_before = (
        datetime(
            year or today.year,
            month or 12,
            monthrange(dated_after.year, dated_after.month)[1],
            23,
            59,
            59,
            tzinfo=TIMEZONE,
        )
        if month or year
        else None
    )
    if dated_after and dated_after.date() > today.date():
        raise ValueError("Selected date is about the future")
    if month:
        dated_name = dated_after.strftime("_%m-%Y")
    elif year:
        dated_name = dated_after.strftime("_%Y")
    else:
        dated_name = ""
    return dated_after, dated_before, dated_name


def set_files(files: list):
    def extract_data(data):
        name, file = data.split("_downloaded_")
        date, extension = file.split(".")
        return (name, date, extension)

    return [
        {
            "path": file,
            "index": str(index + 1),
            "name": extract_data(file)[0],
            "date": extract_data(file)[1],
            "extension": extract_data(file)[2],
        }
        for index, file in enumerate(files)
    ]


def get_accounts(accounts: list):
    return sorted(
        (
            {"id": account["id"], "name": account["name"]}
            for account in accounts
            if not account["isBankSync"]
        ),
        key=lambda account: (
            account["name"] != DEFAULT_ACCOUNT,
            account["name"].lower(),
        ),
    )


def get_category(record: dict):
    return record.get("category") or UNCATEGORIZED


def generate_csv(data: list, filepath: str, additional_data: tuple | None = None):
    cleaned_path = filepath.lower()
    today = datetime.now(TIMEZONE).date().strftime("%d-%m-%Y")
    filename = (
        f"{cleaned_path}_downloaded_{today}.csv"
        if ".csv" not in f"{cleaned_path}_downloaded_{today}"
        else f"{cleaned_path}_downloaded_{today}"
    )
    output_folder = enums_folders.get_folder_prop("output", "value")
    data_frame_principal = pd.DataFrame(data)
    data_frame_additional = None
    if additional_data:
        listing_additional_data = [
            [d.capitalize() if isinstance(d, str) else d] for d in additional_data
        ]
        data_frame_additional = pd.DataFrame(
            listing_additional_data[1], columns=listing_additional_data[0]
        )

    df = pd.concat([data_frame_principal, data_frame_additional], ignore_index=True)
    return df.to_csv(
        sep=";",
        index=False,
        header=True,
        float_format="%.0f",
        path_or_buf=f"{output_folder}/{filename}",
    )


def number_to_decimal(number):
    return Decimal(str(number)).quantize(Decimal("0.00"), rounding=ROUND_HALF_UP)


def average_days(start: datetime | None, end: datetime | None, records: list):
    if not start:
        first = datetime.fromisoformat(records[0]["recordDate"]).astimezone(TIMEZONE)
        last = datetime.fromisoformat(records[-1]["recordDate"]).astimezone(TIMEZONE)
        start = datetime(first.year, 1, 1, tzinfo=TIMEZONE)
        end = datetime(last.year, 12, 31, tzinfo=TIMEZONE)
    return max(1, (min(end, datetime.now(TIMEZONE)) - start).days + 1)


def generate_expense(csv: bool, days: int | None, records: list, filename: str):
    df = []
    dt_d = 0
    for i, record in enumerate(records):
        category = get_category(record)
        moment = datetime.fromisoformat(record["recordDate"]).astimezone(TIMEZONE)
        currency = record["amount"]["currencyCode"]
        cost = number_to_decimal(abs(record["convertedAmount"]["value"]))
        dt_d = dt_d + cost
        df.append(
            {
                "Number": i + 1,
                "Description": record.get("note") or record.get("counterParty") or "",
                "Date": moment.strftime("%d %B %Y"),
                "Category": category["name"],
                "Account": record["accountName"],
                "Cost": cost,
                "Total": dt_d,
                "Currency": f"{currency} > EUR" if currency != "EUR" else currency,
                "categoryId": category["id"],
                "day": moment.date().isoformat(),
            }
        )
    if csv and df:
        d_df = [
            {k: v for k, v in obj.items() if k not in ("categoryId", "day")}
            for obj in df
        ]
        generate_csv(d_df, filename, ("average", number_to_decimal(dt_d / days)))
    return {"table": df, "days": days}
