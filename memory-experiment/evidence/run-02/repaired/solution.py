import csv
import io

def clean_csv(text: str) -> str:
    # 只保留这三列，且顺序固定
    wanted_columns = ['order_id', 'customer', 'amount_cent']

    # 用于存储最后出现的行数据，key是order_id，value是dict（列名->值）
    last_rows = {}
    # 记录order_id最后出现的顺序，用于排序输出
    order_id_order = []

    # 读取输入CSV
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    # 如果输入只有表头，直接输出表头
    if reader.fieldnames is None:
        # 无表头，输出固定表头
        output_io = io.StringIO()
        writer = csv.DictWriter(output_io, fieldnames=wanted_columns)
        writer.writeheader()
        return output_io.getvalue()

    # 确认输入中包含所需列
    for col in wanted_columns:
        if col not in reader.fieldnames:
            # 缺少必要列，输出只有表头
            output_io = io.StringIO()
            writer = csv.DictWriter(output_io, fieldnames=wanted_columns)
            writer.writeheader()
            return output_io.getvalue()

    for row in reader:
        order_id = row['order_id']
        # 记录order_id最后出现的顺序
        if order_id in last_rows:
            # 已存在，先移除旧的顺序位置，后面再append，保证顺序是最后出现的顺序
            order_id_order.remove(order_id)
        order_id_order.append(order_id)

        # 处理amount_cent字段
        amount_cent_raw = row['amount_cent']
        if amount_cent_raw.strip() == '':
            amount_cent = 'NA'
        elif amount_cent_raw == '0':
            amount_cent = '0'
        else:
            amount_cent = amount_cent_raw

        # 保存最后出现的行数据，只保留需要的列
        last_rows[order_id] = {
            'order_id': order_id,
            'customer': row['customer'],
            'amount_cent': amount_cent
        }

    # 输出CSV文本
    output_io = io.StringIO()
    writer = csv.DictWriter(output_io, fieldnames=wanted_columns, quoting=csv.QUOTE_MINIMAL)
    writer.writeheader()

    for oid in order_id_order:
        row = last_rows[oid]
        writer.writerow(row)

    return output_io.getvalue()