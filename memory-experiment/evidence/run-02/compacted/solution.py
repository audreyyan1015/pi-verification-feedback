import csv
import io

def clean_csv(text: str) -> str:
    # Use StringIO to simulate file for csv.reader and csv.writer
    input_io = io.StringIO(text)
    reader = csv.DictReader(input_io)

    # We want to keep only these columns in this order
    wanted_columns = ['order_id', 'customer', 'amount_cent']

    # Dictionary to store last occurrence of each order_id
    # Key: order_id, Value: dict of the row
    last_occurrence = {}

    # Track the order of last occurrences by storing order_ids in list
    order_ids_in_order = []

    for row in reader:
        order_id = row['order_id']
        # If order_id seen before, remove old occurrence from order_ids_in_order
        if order_id in last_occurrence:
            # Remove old occurrence
            order_ids_in_order.remove(order_id)
        # Append current occurrence
        order_ids_in_order.append(order_id)
        # Store the whole row
        last_occurrence[order_id] = row

    # Prepare output
    output_io = io.StringIO()
    writer = csv.writer(output_io, lineterminator='\n')

    # Write header
    writer.writerow(wanted_columns)

    # If no data rows, just return header
    if not order_ids_in_order:
        return output_io.getvalue()

    for order_id in order_ids_in_order:
        row = last_occurrence[order_id]
        # Extract wanted columns
        order_id_val = row['order_id']  # keep as string, preserve leading zeros
        customer_val = row['customer']  # preserve original formatting
        amount_cent_val = row['amount_cent']

        # Process amount_cent according to rules
        if amount_cent_val.strip() == '':
            amount_cent_val = 'NA'
        elif amount_cent_val == '0':
            amount_cent_val = '0'
        else:
            # keep original formatting
            pass

        # Write row
        writer.writerow([order_id_val, customer_val, amount_cent_val])

    return output_io.getvalue()
