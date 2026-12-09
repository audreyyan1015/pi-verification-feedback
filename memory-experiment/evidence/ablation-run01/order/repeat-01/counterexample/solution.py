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

    # We need to keep the order of last appearance, so we will track all rows and update order_pos accordingly
    rows = list(reader)
    for i, row in enumerate(rows):
        order_id = row.get('order_id', '')
        if order_id == '':
            continue
        filtered_row = {col: row.get(col, '') for col in needed_cols}

        amount = filtered_row['amount_cent']
        if amount.strip() == '':
            filtered_row['amount_cent'] = 'NA'
        else:
            filtered_row['amount_cent'] = amount

        # If order_id already in order_pos, remove it to update its position to last
        if order_id in order_pos:
            order_pos.remove(order_id)
        order_pos.append(order_id)

        order_map[order_id] = filtered_row

    output_io = io.StringIO()
    writer = csv.DictWriter(output_io, fieldnames=needed_cols, lineterminator='\n')
    writer.writeheader()

    for oid in order_pos:
        writer.writerow(order_map[oid])

    return output_io.getvalue()
