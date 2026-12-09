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

    # 为了保证最后出现的顺序，先遍历所有行，记录每个order_id最后出现的索引
    rows = list(reader)
    last_pos = {}
    for i, row in enumerate(rows):
        order_id = row.get('order_id', '')
        if order_id != '':
            last_pos[order_id] = i

    # 按最后出现的索引排序order_id
    sorted_order_ids = sorted(last_pos.items(), key=lambda x: x[1])

    # 取每个order_id最后出现的行
    for order_id, pos in sorted_order_ids:
        row = rows[pos]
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

    for order_id, _ in sorted_order_ids:
        writer.writerow(order_map[order_id])

    return output_io.getvalue()
