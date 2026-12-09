import csv
import io

def clean_csv(text: str) -> str:
    # Use StringIO to read and write CSV text
    input_io = io.StringIO(text)
    output_io = io.StringIO()

    # Read input CSV
    reader = csv.DictReader(input_io)

    # Prepare to keep last occurrence of each order_id
    # Use dict to store order_id -> row dict
    # Also keep order of last occurrence by storing keys in list
    last_occurrence = {}
    order_ids_in_order = []

    # We only keep these columns
    wanted_columns = ['order_id', 'customer', 'amount_cent']

    for row in reader:
        order_id = row.get('order_id', '')
        if order_id == '':
            # Skip rows without order_id
            continue
        # If order_id already seen, remove old occurrence from order_ids_in_order
        if order_id in last_occurrence:
            # Remove old occurrence from order_ids_in_order
            # We will append again to keep last occurrence order
            order_ids_in_order.remove(order_id)
        order_ids_in_order.append(order_id)

        # Process amount_cent
        amount = row.get('amount_cent', '')
        if amount.strip() == '':
            amount = 'NA'
        elif amount == '0':
            amount = '0'
        else:
            # Keep original text as is
            amount = amount

        # Store only wanted columns
        last_occurrence[order_id] = {
            'order_id': order_id,
            'customer': row.get('customer', ''),
            'amount_cent': amount
        }

    # Write output CSV
    writer = csv.DictWriter(output_io, fieldnames=wanted_columns, quoting=csv.QUOTE_MINIMAL)
    writer.writeheader()

    for oid in order_ids_in_order:
        writer.writerow(last_occurrence[oid])

    return output_io.getvalue()