import csv
import io

def clean_csv(text: str) -> str:
    # 读取输入CSV文本
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    # 只保留这三列，且顺序固定
    keys = ['order_id', 'customer', 'amount_cent']

    # 用字典保存最后出现的记录，key为order_id，value为整行数据（只保留需要的列）
    # 由于要保持最后出现顺序，使用普通dict，Python3.7+ dict保持插入顺序
    last_records = {}

    for row in reader:
        order_id = row['order_id']
        # 取需要的三列
        customer = row['customer']
        amount_cent = row['amount_cent']

        # 处理amount_cent：空字符串或仅空格写成NA，0保留0，其他原样
        if amount_cent.strip() == '':
            amount_cent = 'NA'
        # else keep original text including '0' or other numeric strings

        # 更新字典，覆盖之前的同order_id记录
        last_records[order_id] = {'order_id': order_id, 'customer': customer, 'amount_cent': amount_cent}

    # 输出CSV文本
    output_io = io.StringIO()
    writer = csv.DictWriter(output_io, fieldnames=keys, quoting=csv.QUOTE_MINIMAL)
    writer.writeheader()

    # 按最后出现顺序输出
    for record in last_records.values():
        writer.writerow(record)

    return output_io.getvalue()