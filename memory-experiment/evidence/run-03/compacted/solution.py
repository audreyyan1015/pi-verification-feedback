import csv
import io

def clean_csv(text: str) -> str:
    # Use StringIO to read and write CSV text
    input_io = io.StringIO(text)
    output_io = io.StringIO()

    # Read input CSV with csv.DictReader
    reader = csv.DictReader(input_io)

    # Check if required columns exist
    required_cols = ['order_id', 'customer', 'amount_cent']
    for col in required_cols:
        if col not in reader.fieldnames:
            # If any required column missing, output only header
            writer = csv.DictWriter(output_io, fieldnames=required_cols)
            writer.writeheader()
            return output_io.getvalue()

    # Dictionary to store last occurrence of each order_id
    # Key: order_id (string), Value: dict with keys order_id, customer, amount_cent
    last_occurrence = {}
    order_ids_in_order = []  # to keep track of order of last occurrences

    for row in reader:
        order_id = row['order_id']
        customer = row['customer']
        amount_cent = row['amount_cent']

        # Normalize amount_cent: empty or whitespace-only -> 'NA', keep zero and others as is
        if amount_cent.strip() == '':
            amount_cent = 'NA'

        # Update last occurrence
        if order_id in last_occurrence:
            # Replace previous occurrence
            last_occurrence[order_id] = {'order_id': order_id, 'customer': customer, 'amount_cent': amount_cent}
            # Move order_id to end to reflect last occurrence order
            order_ids_in_order.remove(order_id)
            order_ids_in_order.append(order_id)
        else:
            last_occurrence[order_id] = {'order_id': order_id, 'customer': customer, 'amount_cent': amount_cent}
            order_ids_in_order.append(order_id)

    # Write output CSV with only required columns
    writer = csv.DictWriter(output_io, fieldnames=required_cols, quoting=csv.QUOTE_MINIMAL)
    writer.writeheader()

    for oid in order_ids_in_order:
        writer.writerow(last_occurrence[oid])

    return output_io.getvalue()