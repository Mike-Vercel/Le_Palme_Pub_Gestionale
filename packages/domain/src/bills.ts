/**
 * A table or a takeaway is one order, however many comande (additions) it took: the reports count
 * bills. An order outside a bill counts by itself.
 */
export interface BillOrder {
  id: string;
  tabId: string | null;
  status: string;
  fulfillmentType: string;
}

const CANCELLED = new Set(["CANCELLED", "REFUNDED"]);

export const billOf = (o: Pick<BillOrder, "id" | "tabId">): string => o.tabId ?? o.id;

/** Bills of these orders: sold, by type, and wholly cancelled (nothing of the bill was sold). */
export function countBills(rows: BillOrder[]): {
  orders: number;
  delivery: number;
  pickup: number;
  cancelled: number;
} {
  const sold = rows.filter((o) => !CANCELLED.has(o.status));
  const soldBills = new Set(sold.map(billOf));
  const bills = (list: BillOrder[]) => new Set(list.map(billOf)).size;
  return {
    orders: soldBills.size,
    delivery: bills(sold.filter((o) => o.fulfillmentType === "DELIVERY")),
    pickup: bills(sold.filter((o) => o.fulfillmentType === "PICKUP")),
    cancelled: new Set(rows.filter((o) => CANCELLED.has(o.status) && !soldBills.has(billOf(o))).map(billOf)).size,
  };
}
