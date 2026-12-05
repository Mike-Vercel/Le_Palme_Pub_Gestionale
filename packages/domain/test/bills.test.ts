import { describe, expect, it } from "vitest";
import { countBills } from "../src/bills";

const order = (id: string, tabId: string | null, status = "PREPARING", fulfillmentType = "DINE_IN") => ({
  id,
  tabId,
  status,
  fulfillmentType,
});

describe("ordini contati per conto", () => {
  it("un tavolo con le aggiunte è un ordine solo, un asporto pure", () => {
    const counts = countBills([
      order("a", "tavolo-2"),
      order("b", "tavolo-2"),
      order("c", "tavolo-2"),
      order("d", "asporto-traina", "PREPARING", "PICKUP"),
      order("e", "asporto-traina", "PREPARING", "PICKUP"),
    ]);
    expect(counts).toEqual({ orders: 2, delivery: 0, pickup: 1, cancelled: 0 });
  });

  it("annullato solo se del conto non è rimasto niente", () => {
    const counts = countBills([
      // A comanda taken off a table that goes on: not a cancelled order.
      order("a", "tavolo-1", "CANCELLED"),
      order("b", "tavolo-1"),
      // A whole takeaway cancelled.
      order("c", "asporto", "CANCELLED", "PICKUP"),
      order("d", "asporto", "REFUNDED", "PICKUP"),
      // An order without a bill.
      order("e", null, "DELIVERED", "DELIVERY"),
    ]);
    expect(counts).toEqual({ orders: 2, delivery: 1, pickup: 0, cancelled: 1 });
  });
});
