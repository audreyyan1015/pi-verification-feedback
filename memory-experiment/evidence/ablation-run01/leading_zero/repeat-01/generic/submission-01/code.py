import csv
import io

def clean_csv(text: str) -> str:
    # 读取输入CSV文本
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    # 只保留 order_id, customer, amount_cent 三列
    # 以 order_id 为键，保留最后出现的记录，且记录出现顺序
    order_map = {}
    order_keys = []

    for row in reader:
        order_id = row.get('order_id', '')
        if order_id == '':
            continue
        # 只保留需要的字段
        customer = row.get('customer', '')
        amount_cent = row.get('amount_cent', '')

        # 处理 amount_cent 字段
        # 空字符串或只有空格的金额写成 NA，数值 0 保留为 0
        if amount_cent.strip() == '':
            amount_cent_clean = 'NA'
        else:
            amount_cent_clean = amount_cent

        # 如果 order_id 已存在，更新内容并调整顺序
        if order_id in order_map:
            # 删除旧顺序
            order_keys.remove(order_id)
        order_map[order_id] = (customer, amount_cent_clean)
        order_keys.append(order_id)

    # 输出CSV文本
    output_io = io.StringIO()
    writer = csv.writer(output_io, lineterminator='\n')
    # 写表头
    writer.writerow(['order_id', 'customer', 'amount_cent'])

    for oid in order_keys:
        customer, amount_cent_clean = order_map[oid]
        writer.writerow([str(int(oid)) if oid.isdigit() else oid, customer, amount_cent_clean])

    return output_io.getvalue()
