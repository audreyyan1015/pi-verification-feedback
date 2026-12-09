import csv
import io

def clean_csv(text: str) -> str:
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    order_map = {}
    order_keys = []

    for row in reader:
        order_id = row.get('order_id', '')
        if order_id == '':
            continue
        customer = row.get('customer', '')
        amount_cent = row.get('amount_cent', '')

        # 处理 amount_cent 字段
        if amount_cent.strip() == '':
            amount_cent_clean = 'NA'
        else:
            amount_cent_clean = amount_cent

        if order_id in order_map:
            order_keys.remove(order_id)
        order_map[order_id] = (customer, amount_cent_clean)
        order_keys.append(order_id)

    output_io = io.StringIO()
    writer = csv.writer(output_io, lineterminator='\n')
    writer.writerow(['order_id', 'customer', 'amount_cent'])

    for oid in order_keys:
        customer, amount_cent_clean = order_map[oid]
        # 保留 order_id 原始字符串格式，包含前导零
        writer.writerow([oid, customer, amount_cent_clean])

    return output_io.getvalue()
