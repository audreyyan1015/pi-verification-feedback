import csv
import io

def clean_csv(text: str) -> str:
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    needed_cols = ['order_id', 'customer', 'amount_cent']

    # 如果输入只有表头，且不包含需要的列，输出只输出需要的表头
    if reader.fieldnames is None:
        output_io = io.StringIO()
        writer = csv.DictWriter(output_io, fieldnames=needed_cols)
        writer.writeheader()
        return output_io.getvalue()

    order_map = {}
    order_pos = []

    for row in reader:
        order_id = row.get('order_id', '')
        if order_id == '':
            continue

        filtered_row = {col: row.get(col, '') for col in needed_cols}

        amount = filtered_row['amount_cent']
        if amount.strip() == '':
            filtered_row['amount_cent'] = 'NA'
        else:
            filtered_row['amount_cent'] = amount

        if order_id not in order_map:
            order_pos.append(order_id)
        order_map[order_id] = filtered_row

    output_io = io.StringIO()
    writer = csv.DictWriter(output_io, fieldnames=needed_cols, lineterminator='\n')
    writer.writeheader()

    for oid in order_pos:
        writer.writerow(order_map[oid])

    return output_io.getvalue()
