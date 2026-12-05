import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

export interface TicketDraftInput {
  id?: string;
  name: string;
  price: string;
  quantity: string;
  description: string;
  sold?: number;
}

export interface ExistingTicketRecord {
  id: string;
  name: string;
  price: number;
  quantity: number;
  sold: number;
  is_active: boolean;
}

export interface TicketInsertRow {
  event_id: string;
  name: string;
  description: string | null;
  price: number;
  quantity: number;
}

export interface TicketUpdateItem {
  id: string;
  payload: {
    name: string;
    description: string | null;
    price: number;
    quantity: number;
    is_active: boolean;
  };
}

export interface PlanTicketSyncParams {
  eventId: string;
  isFree: boolean;
  maxAttendees?: string | number | null;
  drafts: TicketDraftInput[];
  existingTickets: ExistingTicketRecord[];
}

export interface TicketSyncPlan {
  toUpdate: TicketUpdateItem[];
  toInsert: TicketInsertRow[];
  toRemove: ExistingTicketRecord[];
  freeTicketToCreate: {
    event_id: string;
    name: string;
    price: number;
    quantity: number;
  } | null;
}

interface DynamicOrdersFilterBuilder {
  eq(column: string, value: string): PromiseLike<{ count: number | null; error: unknown }>;
}

interface DynamicOrdersTable {
  select(
    columns: string,
    options: { count: "exact"; head: true }
  ): DynamicOrdersFilterBuilder;
}

interface DynamicFromClient {
  from(table: "orders"): DynamicOrdersTable;
}

export type TicketSyncClient = Pick<SupabaseClient<Database>, "from">;

export function parseTicketPrice(raw: string): number {
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

export function parseTicketQuantity(raw: string, fallback = 100): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

function resolveFreeCapacity(maxAttendees?: string | number | null): number {
  const n = typeof maxAttendees === "number" ? maxAttendees : Number(maxAttendees);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1000;
}

/**
 * Computes separate update, insert, and removal sets for `ticket_types` so
 * existing rows (with `id`) and newly added rows (without `id`) are never
 * mixed in a single PostgREST bulk upsert (which sends `id = NULL` for rows
 * missing `id`).
 */
export function planTicketTypeSync({
  eventId,
  isFree,
  maxAttendees,
  drafts,
  existingTickets,
}: PlanTicketSyncParams): TicketSyncPlan {
  const activeExisting = existingTickets.filter((t) => t.is_active !== false);

  if (isFree) {
    const freeQuantity = resolveFreeCapacity(maxAttendees);
    const reusableFreeTicket =
      activeExisting.find((t) => t.name.trim().toLowerCase() === "free admission" && t.price === 0) ||
      activeExisting.find((t) => t.price === 0);

    const toUpdate: TicketUpdateItem[] = reusableFreeTicket
      ? [
          {
            id: reusableFreeTicket.id,
            payload: {
              name: reusableFreeTicket.name || "Free Admission",
              description: null,
              price: 0,
              quantity: freeQuantity,
              is_active: true,
            },
          },
        ]
      : [];

    const toRemove = activeExisting.filter((t) => t.id !== reusableFreeTicket?.id);

    return {
      toUpdate,
      toInsert: [],
      toRemove,
      freeTicketToCreate: reusableFreeTicket
        ? null
        : {
            event_id: eventId,
            name: "Free Admission",
            price: 0,
            quantity: freeQuantity,
          },
    };
  }

  const validDrafts = drafts.filter((t) => t.name.trim().length > 0);
  const retainedIds = new Set<string>();
  const toUpdate: TicketUpdateItem[] = [];
  const toInsert: TicketInsertRow[] = [];

  for (const draft of validDrafts) {
    const cleanName = draft.name.trim();
    const cleanDescription = draft.description.trim() || null;
    const price = parseTicketPrice(draft.price);
    const quantity = parseTicketQuantity(draft.quantity, 100);

    if (draft.id) {
      retainedIds.add(draft.id);
      toUpdate.push({
        id: draft.id,
        payload: {
          name: cleanName,
          description: cleanDescription,
          price,
          quantity,
          is_active: true,
        },
      });
    } else {
      toInsert.push({
        event_id: eventId,
        name: cleanName,
        description: cleanDescription,
        price,
        quantity,
      });
    }
  }

  const toRemove = activeExisting.filter((t) => !retainedIds.has(t.id));

  return {
    toUpdate,
    toInsert,
    toRemove,
    freeTicketToCreate: null,
  };
}

/**
 * Checks whether a removed ticket tier has any sales, registrations, or orders.
 * Fails closed (returns true) if reference counts cannot be verified so historical
 * attendee/order links are never wiped by `ON DELETE SET NULL`.
 */
async function hasTicketReferences(
  supabase: TicketSyncClient,
  ticket: ExistingTicketRecord
): Promise<boolean> {
  if ((ticket.sold || 0) > 0) return true;

  const dynamicClient = supabase as unknown as DynamicFromClient;

  const [regRes, orderRes] = await Promise.all([
    supabase
      .from("registrations")
      .select("id", { count: "exact", head: true })
      .eq("ticket_type_id", ticket.id),
    dynamicClient
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("ticket_type_id", ticket.id),
  ]);

  if (regRes.error || orderRes.error) return true;
  return (regRes.count ?? 0) > 0 || (orderRes.count ?? 0) > 0;
}

export async function syncEventTicketTypes(
  supabase: TicketSyncClient,
  params: PlanTicketSyncParams
): Promise<{ insertedIds: string[] }> {
  const plan = planTicketTypeSync(params);
  const insertedIds: string[] = [];

  for (const item of plan.toUpdate) {
    const { error } = await supabase
      .from("ticket_types")
      .update(item.payload)
      .eq("id", item.id)
      .eq("event_id", params.eventId);

    if (error) {
      throw error;
    }
  }

  if (plan.toInsert.length > 0) {
    const { data, error } = await supabase
      .from("ticket_types")
      .insert(plan.toInsert)
      .select("id");

    if (error) {
      throw error;
    }

    if (Array.isArray(data)) {
      for (const row of data) {
        if (row?.id) insertedIds.push(row.id);
      }
    }
  }

  if (plan.freeTicketToCreate) {
    const { data, error } = await supabase
      .from("ticket_types")
      .insert(plan.freeTicketToCreate)
      .select("id");

    if (error) {
      throw error;
    }

    if (Array.isArray(data)) {
      for (const row of data) {
        if (row?.id) insertedIds.push(row.id);
      }
    }
  }

  for (const ticket of plan.toRemove) {
    const referenced = await hasTicketReferences(supabase, ticket);

    if (referenced) {
      const { error } = await supabase
        .from("ticket_types")
        .update({ is_active: false })
        .eq("id", ticket.id)
        .eq("event_id", params.eventId);

      if (error) throw error;
    } else {
      const { error } = await supabase
        .from("ticket_types")
        .delete()
        .eq("id", ticket.id)
        .eq("event_id", params.eventId);

      if (error) throw error;
    }
  }

  return { insertedIds };
}
