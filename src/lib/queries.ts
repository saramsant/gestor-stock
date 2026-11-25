import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getMe } from "./auth.functions";
import { lisbonDayEndExclusiveIso, lisbonDayStartIso } from "./dates";
import type { Database } from "@/integrations/supabase/types";

export type Warehouse = Database["public"]["Tables"]["warehouses"]["Row"];
export type Category = Database["public"]["Tables"]["categories"]["Row"];
export type Product = Database["public"]["Tables"]["products"]["Row"];
export type Resident = Database["public"]["Tables"]["residents"]["Row"];
export type Zone = Database["public"]["Tables"]["zones"]["Row"];
export type Supplier = Database["public"]["Tables"]["suppliers"]["Row"];
export type Staff = Database["public"]["Tables"]["staff"]["Row"];
export type Movement = Database["public"]["Tables"]["stock_movements"]["Row"];
export type Invoice = Database["public"]["Tables"]["invoices"]["Row"];
export type InvoiceItem = Database["public"]["Tables"]["invoice_items"]["Row"];

export type ProductWithStock = Product & {
  stock: number;
  category: { name: string } | null;
  warehouse: Pick<Warehouse, "code" | "name">;
};

export type WarehouseCode = "alimentar" | "higiene" | "limpeza";

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () => getMe(),
  staleTime: 5 * 60_000,
});

export const warehousesQuery = queryOptions({
  queryKey: ["warehouses"],
  queryFn: async () => {
    const { data, error } = await supabase.from("warehouses").select("*").order("sort_order");
    if (error) throw error;
    return data;
  },
  staleTime: Infinity,
});

export const categoriesQuery = queryOptions({
  queryKey: ["categories"],
  queryFn: async () => {
    const { data, error } = await supabase.from("categories").select("*").order("name");
    if (error) throw error;
    return data;
  },
});

export const productsQuery = (opts?: {
  warehouseCode?: WarehouseCode;
  includeInactive?: boolean;
}) =>
  queryOptions({
    queryKey: ["products", opts?.warehouseCode ?? "all", opts?.includeInactive ?? false],
    queryFn: async (): Promise<ProductWithStock[]> => {
      let q = supabase
        .from("products")
        .select("*, category:categories(name), warehouse:warehouses!inner(code, name)")
        .order("name");
      if (opts?.warehouseCode) q = q.eq("warehouse.code", opts.warehouseCode);
      if (!opts?.includeInactive) q = q.eq("active", true);
      const { data, error } = await q;
      if (error) throw error;

      const { data: stocks, error: stockError } = await supabase.from("product_stock").select("*");
      if (stockError) throw stockError;
      const stockMap = new Map((stocks ?? []).map((s) => [s.product_id, Number(s.stock)]));

      return (data ?? []).map((p) => ({
        ...(p as unknown as Product),
        category: (p as any).category ?? null,
        warehouse: (p as any).warehouse,
        stock: stockMap.get(p.id) ?? 0,
      }));
    },
  });

export const residentsQuery = (includeInactive = false) =>
  queryOptions({
    queryKey: ["residents", includeInactive],
    queryFn: async () => {
      let q = supabase.from("residents").select("*").order("name");
      if (!includeInactive) q = q.eq("active", true);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });

export const zonesQuery = (includeInactive = false) =>
  queryOptions({
    queryKey: ["zones", includeInactive],
    queryFn: async () => {
      let q = supabase.from("zones").select("*").order("name");
      if (!includeInactive) q = q.eq("active", true);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });

export const suppliersQuery = queryOptions({
  queryKey: ["suppliers"],
  queryFn: async () => {
    const { data, error } = await supabase.from("suppliers").select("*").order("name");
    if (error) throw error;
    return data;
  },
});

export type StaffWithRoles = Pick<
  Staff,
  | "id"
  | "name"
  | "active"
  | "must_change_pin"
  | "created_at"
  | "employee_number"
  | "pin_provisional_expires_at"
> & {
  roles: Database["public"]["Enums"]["app_role"][];
};

export const staffQuery = queryOptions({
  queryKey: ["staff"],
  queryFn: async (): Promise<StaffWithRoles[]> => {
    const { data, error } = await supabase
      .from("staff")
      .select(
        "id, employee_number, name, active, must_change_pin, created_at, pin_provisional_expires_at, user_roles(role)",
      )
      .order("employee_number");
    if (error) throw error;
    return (data ?? []).map((s: any) => ({
      id: s.id,
      employee_number: s.employee_number,
      name: s.name,
      active: s.active,
      must_change_pin: s.must_change_pin,
      created_at: s.created_at,
      pin_provisional_expires_at: s.pin_provisional_expires_at ?? null,
      roles: (s.user_roles ?? []).map((r: any) => r.role),
    }));
  },
});

export type MovementRow = Movement & {
  /** Campo calculado (SQL `reversed`): este movimento foi estornado (ex.: fatura anulada). */
  reversed: boolean;
  product: { name: string; stock_unit: string } | null;
  staff: { name: string } | null;
  resident: { name: string; room: string | null } | null;
  zone: { name: string } | null;
  warehouse: { code: string; name: string } | null;
  supplier: { name: string } | null;
};

export type MovementFilters = {
  warehouseId?: string;
  productId?: string;
  staffId?: string;
  residentId?: string;
  type?: Database["public"]["Enums"]["movement_type"];
  /** Início do período (ISO, inclusive). */
  from?: string;
  /** Fim do período (ISO, exclusivo: início do dia seguinte). */
  to?: string;
  limit?: number;
};

export const movementsQuery = (filters: MovementFilters) =>
  queryOptions({
    queryKey: ["movements", filters],
    queryFn: async (): Promise<MovementRow[]> => {
      let q = supabase
        .from("stock_movements")
        .select(
          "*, reversed, product:products(name, stock_unit), staff:staff(name), resident:residents(name, room), zone:zones(name), warehouse:warehouses(code, name), supplier:suppliers(name)",
        )
        .order("created_at", { ascending: false })
        .limit(filters.limit ?? 300);
      if (filters.warehouseId) q = q.eq("warehouse_id", filters.warehouseId);
      if (filters.productId) q = q.eq("product_id", filters.productId);
      if (filters.staffId) q = q.eq("staff_id", filters.staffId);
      if (filters.residentId) q = q.eq("resident_id", filters.residentId);
      if (filters.type) q = q.eq("type", filters.type);
      if (filters.from) q = q.gte("created_at", filters.from);
      if (filters.to) q = q.lt("created_at", filters.to);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as unknown as MovementRow[];
    },
  });

export const recentMyMovementsQuery = queryOptions({
  queryKey: ["movements", "mine-recent"],
  queryFn: async (): Promise<MovementRow[]> => {
    const { data, error } = await supabase
      .from("stock_movements")
      .select(
        "*, product:products(name, stock_unit), staff:staff(name), resident:residents(name, room), zone:zones(name), warehouse:warehouses(code, name), supplier:suppliers(name)",
      )
      .order("created_at", { ascending: false })
      .limit(8);
    if (error) throw error;
    return (data ?? []) as unknown as MovementRow[];
  },
});

export type InvoiceWithSupplier = Invoice & {
  supplier: { name: string } | null;
  created_by: { name: string } | null;
  item_count: number;
};

export const invoicesQuery = queryOptions({
  queryKey: ["invoices"],
  queryFn: async (): Promise<InvoiceWithSupplier[]> => {
    const { data, error } = await supabase
      .from("invoices")
      .select("*, supplier:suppliers(name), created_by:staff(name), invoice_items(count)")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data ?? []).map((inv: any) => ({
      ...inv,
      supplier: inv.supplier ?? null,
      created_by: inv.created_by ?? null,
      item_count: inv.invoice_items?.[0]?.count ?? 0,
    })) as InvoiceWithSupplier[];
  },
});

export type InvoiceItemWithProduct = InvoiceItem & {
  product: {
    name: string;
    purchase_unit: string;
    stock_unit: string;
    purchase_to_stock: number;
  } | null;
};

export const invoiceDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ["invoices", id],
    queryFn: async () => {
      const { data: invoice, error } = await supabase
        .from("invoices")
        .select("*, supplier:suppliers(*), created_by:staff(name)")
        .eq("id", id)
        .single();
      if (error) throw error;

      const { data: items, error: itemsError } = await supabase
        .from("invoice_items")
        .select("*, product:products(id, name, purchase_unit, stock_unit, purchase_to_stock)")
        .eq("invoice_id", id)
        .order("created_at");
      if (itemsError) throw itemsError;

      return {
        invoice: invoice as Invoice & {
          supplier: Supplier | null;
          created_by: { name: string } | null;
        },
        items: (items ?? []) as unknown as InvoiceItemWithProduct[],
      };
    },
  });

export type Reception = Database["public"]["Tables"]["haccp_receptions"]["Row"];
export type NonConformity = Database["public"]["Tables"]["haccp_non_conformities"]["Row"];

export type ReceptionRow = Reception & {
  product: { name: string; refrigerated: boolean } | null;
  supplier: { name: string } | null;
  staff: { name: string } | null;
  movement: { input_quantity: number; input_unit: string } | null;
  non_conformities: Pick<NonConformity, "id" | "type" | "description" | "resolved_at">[];
};

export const receptionsQuery = (limit = 200) =>
  queryOptions({
    queryKey: ["haccp", "receptions", limit],
    queryFn: async (): Promise<ReceptionRow[]> => {
      const { data, error } = await supabase
        .from("haccp_receptions")
        .select(
          "*, product:products(name, refrigerated), supplier:suppliers(name), staff:staff!haccp_receptions_staff_id_fkey(name), movement:stock_movements(input_quantity, input_unit), non_conformities:haccp_non_conformities(id, type, description, resolved_at)",
        )
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as unknown as ReceptionRow[];
    },
  });

export type NonConformityRow = NonConformity & {
  product: { name: string } | null;
  equipment: { name: string } | null;
  staff: { name: string } | null;
  resolved_by: { name: string } | null;
  reception: { lot: string | null; supplier: { name: string } | null } | null;
};

const NC_SELECT =
  "*, product:products(name), equipment:equipment(name), staff:staff!haccp_non_conformities_staff_id_fkey(name), resolved_by:staff!haccp_non_conformities_resolved_by_staff_id_fkey(name), reception:haccp_receptions(lot, supplier:suppliers(name))";

/** Não conformidades de um período (para exportar). `to` inclusive. */
export async function fetchNonConformities(opts: {
  from: string;
  to: string;
  status: "todas" | "abertas" | "resolvidas";
}): Promise<NonConformityRow[]> {
  let q = supabase
    .from("haccp_non_conformities")
    .select(NC_SELECT)
    .gte("created_at", lisbonDayStartIso(opts.from))
    .lt("created_at", lisbonDayEndExclusiveIso(opts.to))
    .order("created_at", { ascending: true })
    .limit(5000);
  if (opts.status === "abertas") q = q.is("resolved_at", null);
  if (opts.status === "resolvidas") q = q.not("resolved_at", "is", null);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as NonConformityRow[];
}

/** Definições gerais (limites HACCP). */
export const appSettingsQuery = queryOptions({
  queryKey: ["settings"],
  queryFn: async () => {
    const { data, error } = await supabase.from("app_settings").select("*").maybeSingle();
    if (error) throw error;
    return {
      refrigeratedMaxTemp: Number(data?.refrigerated_max_temp ?? 5),
      shortExpiryDays: Number(data?.short_expiry_days ?? 30),
    };
  },
  staleTime: 60_000,
});

export const nonConformitiesQuery = (onlyOpen: boolean) =>
  queryOptions({
    queryKey: ["haccp", "nc", onlyOpen],
    queryFn: async (): Promise<NonConformityRow[]> => {
      let q = supabase
        .from("haccp_non_conformities")
        .select(NC_SELECT)
        .order("created_at", { ascending: false })
        .limit(300);
      if (onlyOpen) q = q.is("resolved_at", null);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as unknown as NonConformityRow[];
    },
  });

// ---- Fase 5: temperaturas e limpeza ----
export type Equipment = Database["public"]["Tables"]["equipment"]["Row"];
export type TemperatureReading = Database["public"]["Tables"]["equipment_temperatures"]["Row"];
export type CleaningTask = Database["public"]["Tables"]["cleaning_tasks"]["Row"];
export type CleaningLog = Database["public"]["Tables"]["cleaning_logs"]["Row"];

export const equipmentQuery = (includeInactive = false) =>
  queryOptions({
    queryKey: ["equipment", includeInactive],
    queryFn: async () => {
      let q = supabase.from("equipment").select("*").order("sort_order").order("name");
      if (!includeInactive) q = q.eq("active", true);
      const { data, error } = await q;
      if (error) throw error;
      return data as Equipment[];
    },
  });

export type TemperatureRow = TemperatureReading & {
  equipment: { name: string; min_temp: number; max_temp: number } | null;
  staff: { name: string } | null;
};

/** Leituras de temperatura desde uma data (ISO). */
export const temperaturesQuery = (sinceIso: string, limit = 500) =>
  queryOptions({
    queryKey: ["temperatures", sinceIso, limit],
    queryFn: async (): Promise<TemperatureRow[]> => {
      const { data, error } = await supabase
        .from("equipment_temperatures")
        .select("*, equipment:equipment(name, min_temp, max_temp), staff:staff(name)")
        .gte("created_at", sinceIso)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as unknown as TemperatureRow[];
    },
  });

export const cleaningTasksQuery = (includeInactive = false) =>
  queryOptions({
    queryKey: ["cleaning", "tasks", includeInactive],
    queryFn: async () => {
      let q = supabase.from("cleaning_tasks").select("*").order("sort_order").order("name");
      if (!includeInactive) q = q.eq("active", true);
      const { data, error } = await q;
      if (error) throw error;
      return data as CleaningTask[];
    },
  });

export type CleaningLogRow = CleaningLog & {
  task: { name: string; frequency: string } | null;
  zone: { name: string } | null;
  staff: { name: string } | null;
};

export const cleaningLogsQuery = (sinceIso: string, limit = 500) =>
  queryOptions({
    queryKey: ["cleaning", "logs", sinceIso, limit],
    queryFn: async (): Promise<CleaningLogRow[]> => {
      const { data, error } = await supabase
        .from("cleaning_logs")
        .select("*, task:cleaning_tasks(name, frequency), zone:zones(name), staff:staff(name)")
        .gte("created_at", sinceIso)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as unknown as CleaningLogRow[];
    },
  });

// ---- Fase 7: contabilidade ----

/** Início do dia de hoje (hora local) em ISO. */
export function startOfTodayIso() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

export function daysAgoIso(days: number) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d.toISOString();
}
