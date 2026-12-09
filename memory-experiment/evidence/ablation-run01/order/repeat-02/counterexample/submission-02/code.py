import csv
import io

def clean_csv(text: str) -> str:
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    needed_cols = ['order_id', 'customer', 'amount_cent']

    if reader.fieldnames is None:
        output_io = io.StringIO()
        writer = csv.DictWriter(output_io, fieldnames=needed_cols)
        writer.writeheader()
        return output_io.getvalue()

    order_map = {}
    order_pos = []

    # We need to keep the order of last appearance, so we will read all rows first,
    # then iterate from the end to the start to record last appearance order.
    rows = list(reader)

    # Traverse from the end to start to get last appearance order
    seen = set()
    for row in reversed(rows):
        order_id = row.get('order_id', '')
        if order_id == '':
            continue
        if order_id not in seen:
            seen.add(order_id)
            order_pos.append(order_id)

    # Reverse order_pos to get the order of last appearance
    order_pos.reverse()

    # Build order_map with last appearance data
    for row in rows:
        order_id = row.get('order_id', '')
        if order_id == '':
            continue
        filtered_row = {col: row.get(col, '') for col in needed_cols}

        amount = filtered_row['amount_cent']
        if amount.strip() == '':
            filtered_row['amount_cent'] = 'NA'
        else:
            filtered_row['amount_cent'] = amount

        order_map[order_id] = filtered_row

    output_io = io.StringIO()
    writer = csv.DictWriter(output_io, fieldnames=needed_cols, lineterminator='\n')
    writer.writeheader()

    for oid in order_pos:
        writer.writerow(order_map[oid])

    return output_io.getvalue()
