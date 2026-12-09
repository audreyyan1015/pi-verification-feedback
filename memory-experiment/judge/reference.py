"""Judge-only reference. Never include this module in any model input."""
import csv
import io


def clean_csv(text: str) -> str:
    records = {}
    for index, row in enumerate(csv.DictReader(io.StringIO(text, newline=""))):
        records[row["order_id"]] = (index, row)
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(["order_id", "customer", "amount_cent"])
    for _, row in sorted(records.values(), key=lambda item: item[0]):
        amount = row["amount_cent"]
        writer.writerow([row["order_id"], row["customer"], amount if amount.strip() else "NA"])
    return output.getvalue()
