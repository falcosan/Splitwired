from calendar import isleap, monthrange
from collections import Counter
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from json import dumps, loads
from zoneinfo import ZoneInfo

import pandas as pd
import plotly.graph_objects as go
from flask import Request, Response, make_response

from .enums import enums_folders

TIMEZONE = ZoneInfo("Europe/Madrid")
UNCATEGORIZED = {"id": "unknown", "name": "Uncategorized"}


def serializer(data, to_json=False):
    def convert_to_dict(data):
        if hasattr(data, "__dict__"):
            return data.__dict__

    result = dumps(data, default=convert_to_dict)
    return loads(result) if to_json else result


def responser(
    request: Request,
    response: Response,
    header: str,
    secret: str,
    message: str = "Rejected",
):
    if request.headers.get(header) != secret:
        return make_response(dumps({"message": message}), 401)
    else:
        return response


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
        ({"id": account["id"], "name": account["name"]} for account in accounts),
        key=lambda account: account["name"].lower(),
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


def date_to_format(date):
    return datetime.fromisoformat(date).astimezone(TIMEZONE).strftime("%d %B %Y")


def number_to_decimal(number):
    return Decimal(str(number)).quantize(Decimal("0.00"), rounding=ROUND_HALF_UP)


def generate_chart(data, chart_type: str or list[str] = "pie", filename: str = "None"):
    def get_data(value):
        return [d[value] for d in data]

    names = get_data("name")
    counts = Counter(names)
    charts = []
    content = {
        "pie": {
            "type": go.Pie,
            "title": f"Percentage - {filename}" if filename else "Pie chart",
            "filename": f"pie_chart_{filename}" if filename else "pie_chart",
            "labels": names,
            "values": get_data("cost"),
            "textinfo": "label+percent",
            "hovertemplate": "%{label}: <br>%{percent}</br> %{value} €<extra></extra>",
            "hole": 0.3,
            "marker": {"line": {"color": "#000000", "width": 1}},
        },
        "bar": {
            "type": go.Bar,
            "title": f"Quantity - {filename}" if filename else "Bar chart",
            "filename": f"bar_chart_{filename}" if filename else "bar_chart",
            "y": [counts[name] for name in names],
            "x": names,
            "text": "y",
            "customdata": get_data("date"),
            "texttemplate": "%{y}",
            "hovertemplate": "%{x}<br>Date: %{customdata}</br><extra></extra>",
        },
    }
    for chart in [chart_type] if isinstance(chart_type, str) else chart_type:
        chart = chart.lower()
        layout = {
            "title": content[chart]["title"],
            "height": 1024,
            "barmode": "relative",
            "autosize": True,
            "showlegend": False,
            "margin": {"l": 50, "r": 50, "b": 100, "t": 100},
        }
        if chart == "bar":
            layout["yaxis"] = {"tickvals": []}
        config = {
            "autosizable": True,
            "toImageButtonOptions": {
                "format": "svg",
                "filename": content[chart]["filename"],
            },
        }
        data = [
            content[chart]["type"](
                **{
                    k: v
                    for k, v in content[chart].items()
                    if k != "filename" and k != "type" and k != "title"
                }
            )
        ]
        fig = go.Figure(data=data, layout=layout)
        json = fig.to_plotly_json()
        json["config"] = config
        charts.append(json)
    return charts


def generate_expense(
    csv: bool,
    date: tuple,
    records: list,
    filename: str,
    chart: str | list = False,
):
    df = []
    dd = []
    dc = []
    dt_d = 0
    for i, record in enumerate(records):
        category = get_category(record)
        currency = record["amount"]["currencyCode"]
        cost = number_to_decimal(abs(record["convertedAmount"]["value"]))
        dt_d = dt_d + cost
        df.append(
            {
                "Number": i + 1,
                "Description": record.get("note") or record.get("counterParty") or "",
                "Date": date_to_format(record["recordDate"]),
                "Category": category["name"],
                "Account": record["accountName"],
                "Cost": cost,
                "Total": dt_d,
                "Currency": f"{currency} > EUR" if currency != "EUR" else currency,
                "id": record["id"],
            }
        )
        dd.append(
            {
                "id": record["id"],
                "category": {"name": category["name"], "id": category["id"]},
                "cost": cost,
            }
        )
        if chart:
            dc.append(
                {
                    "name": category["name"],
                    "cost": cost,
                    "date": date_to_format(record["recordDate"]),
                }
            )
    if chart:
        dc = generate_chart(dc, chart_type=chart, filename=filename)
    if csv and df:
        d_df = [{k: v for k, v in obj.items() if k != "id"} for obj in df]
        year = date[1]
        month = date[0]
        if year and month:
            today = datetime.now(TIMEZONE)
            if (year, month) == (today.year, today.month):
                average_divider = today.day
            else:
                average_divider = monthrange(year, month)[1]
        elif year:
            average_divider = 366 if isleap(year) else 365
        else:
            start_year = datetime.strptime(df[0]["Date"], "%d %B %Y").year
            end_year = datetime.strptime(df[-1]["Date"], "%d %B %Y").year
            start_date = datetime(start_year, 1, 1)
            end_date = datetime(end_year, 12, 31)
            difference = end_date - start_date
            average_divider = difference.days
        generate_csv(
            d_df, filename, ("average", number_to_decimal(dt_d / average_divider))
        )
    return {"table": df, "data": dd, "chart": dc}
