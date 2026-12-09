import csv
import io

def clean_csv(text: str) -> str:
    # 使用 DictReader 读取输入 CSV
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    # 只保留这三列，且顺序固定
    keys = ['order_id', 'customer', 'amount_cent']

    # 记录最后出现的 order_id 及对应行数据，保持插入顺序
    # Python 3.7+ dict 保持插入顺序
    last_occurrence = {}

    for row in reader:
        order_id = row.get('order_id', '')
        if order_id == '':
            # 跳过无 order_id 的行（一般不会出现）
            continue
        # 处理 amount_cent 字段
        amount = row.get('amount_cent', '')
        if amount.strip() == '':
            amount = 'NA'
        elif amount == '0':
            amount = '0'
        else:
            # 保留原始文本，不做转换
            amount = row['amount_cent']

        # 只保留需要的字段
        filtered_row = {
            'order_id': order_id,
            'customer': row.get('customer', ''),
            'amount_cent': amount
        }

        # 更新最后出现的 order_id 行
        last_occurrence[order_id] = filtered_row

    # 输出 CSV
    output_io = io.StringIO()
    writer = csv.DictWriter(output_io, fieldnames=keys, quoting=csv.QUOTE_MINIMAL)
    writer.writeheader()
    for order_id, row in last_occurrence.items():
        writer.writerow(row)

    return output_io.getvalue()