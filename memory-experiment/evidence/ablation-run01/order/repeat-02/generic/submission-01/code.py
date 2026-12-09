import csv
import io

def clean_csv(text: str) -> str:
    # 读取输入CSV文本
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    # 只保留需要的列
    needed_cols = ['order_id', 'customer', 'amount_cent']

    # 如果输入只有表头，且不包含需要的列，输出只输出需要的表头
    if reader.fieldnames is None:
        output_io = io.StringIO()
        writer = csv.DictWriter(output_io, fieldnames=needed_cols)
        writer.writeheader()
        return output_io.getvalue()

    # 记录订单最后出现的行数据，保持顺序
    order_map = {}
    order_pos = []  # 记录order_id出现顺序

    for row in reader:
        order_id = row.get('order_id', '')
        if order_id == '':
            continue
        # 只保留需要的列
        filtered_row = {col: row.get(col, '') for col in needed_cols}

        # 处理amount_cent列
        amount = filtered_row['amount_cent']
        if amount.strip() == '':
            filtered_row['amount_cent'] = 'NA'
        else:
            # 保留原样，包括0
            filtered_row['amount_cent'] = amount

        # 如果order_id第一次出现，记录顺序
        if order_id not in order_map:
            order_pos.append(order_id)
        # 更新最后出现的记录
        order_map[order_id] = filtered_row

    # 输出CSV文本
    output_io = io.StringIO()
    writer = csv.DictWriter(output_io, fieldnames=needed_cols, lineterminator='\n')
    writer.writeheader()

    for oid in order_pos:
        writer.writerow(order_map[oid])

    return output_io.getvalue()
