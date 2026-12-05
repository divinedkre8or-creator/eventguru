import { describe, it, expect, vi } from "vitest";
import {
  planTicketTypeSync,
  syncEventTicketTypes,
  parseTicketPrice,
  parseTicketQuantity,
  type ExistingTicketRecord,
  type TicketSyncClient,
} from "../lib/ticketSync";

describe("ticketSync numeric parsing", () => {
  it("preserves explicit zero values while falling back on empty or negative inputs", () => {
    expect(parseTicketPrice("0")).toBe(0);
    expect(parseTicketPrice("15000.5")).toBe(15000.5);
    expect(parseTicketPrice("-100")).toBe(0);
    expect(parseTicketPrice("")).toBe(0);

    expect(parseTicketQuantity("0")).toBe(0);
    expect(parseTicketQuantity("250")).toBe(250);
    expect(parseTicketQuantity("-5")).toBe(100);
    expect(parseTicketQuantity("")).toBe(100);
  });
});

describe("planTicketTypeSync", () => {
  const eventId = "evt-123";

  it("separates existing ticket updates from new ticket inserts without an id property (preventing PostgREST id=NULL)", () => {
    const existingTickets: ExistingTicketRecord[] = [
      { id: "t-1", name: "Regular", price: 10000, quantity: 100, sold: 4, is_active: true },
      { id: "t-2", name: "VIP", price: 50000, quantity: 100, sold: 0, is_active: true },
    ];

    const plan = planTicketTypeSync({
      eventId,
      isFree: false,
      drafts: [
        { id: "t-1", name: "Regular Updated", price: "10000", quantity: "120", description: "Entry" },
        { id: "t-2", name: "VIP", price: "50000", quantity: "100", description: "" },
        { name: "VVIP", price: "100000", quantity: "100", description: "" },
        { name: "Table for 5", price: "500000", quantity: "20", description: "Reserved table" },
        { name: "   ", price: "20000", quantity: "10", description: "Blank name ignored" },
      ],
      existingTickets,
    });

    expect(plan.toUpdate).toHaveLength(2);
    expect(plan.toUpdate[0]).toEqual({
      id: "t-1",
      payload: {
        name: "Regular Updated",
        description: "Entry",
        price: 10000,
        quantity: 120,
        is_active: true,
      },
    });

    expect(plan.toInsert).toHaveLength(2);
    for (const row of plan.toInsert) {
      expect(Object.prototype.hasOwnProperty.call(row, "id")).toBe(false);
      expect(row.event_id).toBe(eventId);
    }
    expect(plan.toInsert.map((r) => r.name)).toEqual(["VVIP", "Table for 5"]);
    expect(plan.toRemove).toEqual([]);
    expect(plan.freeTicketToCreate).toBeNull();
  });

  it("queues removed active tickets for safe cleanup and ignores already inactive ones", () => {
    const existingTickets: ExistingTicketRecord[] = [
      { id: "t-1", name: "Regular", price: 10000, quantity: 100, sold: 2, is_active: true },
      { id: "t-2", name: "Early Bird", price: 5000, quantity: 50, sold: 10, is_active: true },
      { id: "t-old", name: "Archived Tier", price: 2500, quantity: 50, sold: 1, is_active: false },
    ];

    const plan = planTicketTypeSync({
      eventId,
      isFree: false,
      drafts: [{ id: "t-1", name: "Regular", price: "10000", quantity: "100", description: "" }],
      existingTickets,
    });

    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toInsert).toHaveLength(0);
    expect(plan.toRemove.map((t) => t.id)).toEqual(["t-2"]);
  });

  it("cleans up Free Admission tier when switching a free event to paid", () => {
    const existingTickets: ExistingTicketRecord[] = [
      { id: "t-free", name: "Free Admission", price: 0, quantity: 1000, sold: 3, is_active: true },
    ];

    const plan = planTicketTypeSync({
      eventId,
      isFree: false,
      drafts: [
        { name: "Standard", price: "10000", quantity: "100", description: "" },
        { name: "VIP", price: "50000", quantity: "50", description: "" },
      ],
      existingTickets,
    });

    expect(plan.toUpdate).toEqual([]);
    expect(plan.toInsert).toHaveLength(2);
    expect(plan.toRemove.map((t) => t.id)).toEqual(["t-free"]);
  });

  it("reuses or creates Free Admission and removes paid tiers when switching to free", () => {
    const existingPaid: ExistingTicketRecord[] = [
      { id: "t-1", name: "Standard", price: 10000, quantity: 100, sold: 5, is_active: true },
    ];

    const planCreateFree = planTicketTypeSync({
      eventId,
      isFree: true,
      maxAttendees: "250",
      drafts: [],
      existingTickets: existingPaid,
    });

    expect(planCreateFree.freeTicketToCreate).toEqual({
      event_id: eventId,
      name: "Free Admission",
      price: 0,
      quantity: 250,
    });
    expect(planCreateFree.toRemove.map((t) => t.id)).toEqual(["t-1"]);

    const existingFree: ExistingTicketRecord[] = [
      { id: "t-free", name: "Free Admission", price: 0, quantity: 1000, sold: 0, is_active: true },
    ];

    const planUpdateFree = planTicketTypeSync({
      eventId,
      isFree: true,
      maxAttendees: "500",
      drafts: [],
      existingTickets: existingFree,
    });

    expect(planUpdateFree.freeTicketToCreate).toBeNull();
    expect(planUpdateFree.toUpdate).toEqual([
      {
        id: "t-free",
        payload: {
          name: "Free Admission",
          description: null,
          price: 0,
          quantity: 500,
          is_active: true,
        },
      },
    ]);
    expect(planUpdateFree.toRemove).toEqual([]);
  });
});

interface RecordedCall {
  table: string;
  op: string;
  payload?: unknown;
  filters: Record<string, string>;
}

describe("syncEventTicketTypes", () => {
  it("updates existing, inserts new without id, soft-archives sold/referenced removals, and deletes unused removals", async () => {
    const calls: RecordedCall[] = [];

    const makeBuilder = (table: string) => {
      const entry: RecordedCall = {
        table,
        op: "",
        filters: {},
      };

      const builder = {
        update(payload: unknown) {
          entry.op = "update";
          entry.payload = payload;
          return builder;
        },
        insert(payload: unknown) {
          entry.op = "insert";
          entry.payload = payload;
          return builder;
        },
        delete() {
          entry.op = "delete";
          return builder;
        },
        select() {
          if (!entry.op) entry.op = "select";
          return builder;
        },
        eq(col: string, val: string) {
          entry.filters[col] = val;
          return builder;
        },
        then<TResult>(resolve: (value: unknown) => TResult): TResult {
          calls.push(entry);
          if (entry.op === "select") {
            const tid = entry.filters.ticket_type_id;
            if (table === "orders" && tid === "t-order-ref") {
              return resolve({ count: 1, error: null });
            }
            return resolve({ count: 0, error: null });
          }
          if (entry.op === "insert") {
            return resolve({ data: [{ id: "new-uuid-1" }], error: null });
          }
          return resolve({ data: null, error: null });
        },
      };

      return builder;
    };

    const mockSupabase = {
      from: vi.fn((table: string) => makeBuilder(table)),
    } as unknown as TicketSyncClient;

    const result = await syncEventTicketTypes(mockSupabase, {
      eventId: "evt-1",
      isFree: false,
      drafts: [
        { id: "t-keep", name: "Keep Tier", price: "10000", quantity: "100", description: "" },
        { name: "Brand New Tier", price: "25000", quantity: "50", description: "New" },
      ],
      existingTickets: [
        { id: "t-keep", name: "Keep Tier", price: 10000, quantity: 100, sold: 2, is_active: true },
        { id: "t-sold", name: "Sold Tier", price: 5000, quantity: 50, sold: 3, is_active: true },
        { id: "t-order-ref", name: "Pending Order Tier", price: 7500, quantity: 50, sold: 0, is_active: true },
        { id: "t-unused", name: "Unused Tier", price: 3000, quantity: 50, sold: 0, is_active: true },
      ],
    });

    expect(result.insertedIds).toEqual(["new-uuid-1"]);

    const keepUpdate = calls.find((c) => c.table === "ticket_types" && c.op === "update" && c.filters.id === "t-keep");
    expect(keepUpdate?.payload).toMatchObject({ name: "Keep Tier", price: 10000, quantity: 100, is_active: true });

    const insertCall = calls.find((c) => c.table === "ticket_types" && c.op === "insert");
    const insertedRows = insertCall?.payload as Array<Record<string, unknown>>;
    expect(insertedRows).toHaveLength(1);
    expect("id" in insertedRows[0]).toBe(false);

    const archiveSold = calls.find((c) => c.table === "ticket_types" && c.op === "update" && c.filters.id === "t-sold");
    expect(archiveSold?.payload).toEqual({ is_active: false });

    const archiveOrdered = calls.find((c) => c.table === "ticket_types" && c.op === "update" && c.filters.id === "t-order-ref");
    expect(archiveOrdered?.payload).toEqual({ is_active: false });

    const deleteUnused = calls.find((c) => c.table === "ticket_types" && c.op === "delete" && c.filters.id === "t-unused");
    expect(deleteUnused).toBeDefined();
    expect(deleteUnused?.filters.event_id).toBe("evt-1");
  });
});
