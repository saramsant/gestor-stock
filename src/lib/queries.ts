import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getMe } from "./auth.functions";
import type { Database } from "@/integrations/supabase/types";

export type Warehouse = Database["public"]["Tables"]["warehouses"]["Row"];
export type Category = Database["public"]["Tables"]["categories"]["Row"];
export type Product = Database["public"]["Tables"]["products"]["Row"];
export type Resident = Database["public"]["Tables"]["residents"]["Row"];
export type Zone = Database["public"]["Tables"]["zones"]["Row"];
export type Supplier = Database["public"]["Tables"]["suppliers"]["Row"];
export type Staff = Database["public"]["Tables"]["staff"]["Row"];
export type Movement = Database["public"]["Tables"]["stock_movements"]["Row"];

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

export const productsQuery = (opts?: { warehouseCode?: WarehouseCode; includeInactive?: boolean }) =>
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

export type StaffWithRoles = Pick<Staff, "id" | "name" | "active" | "must_change_pin" | "created_at"> & {
  roles: Database["public"]["Enums"]["app_role"][];
};

export const staffQuery = queryOptions({
  queryKey: ["staff"],
  queryFn: async (): Promise<StaffWithRoles[]> => {
    const { data, error } = await supabase
      .from("staff")
      .select("id, name, active, must_change_pin, created_at, user_roles(role)")
      .order("name");
    if (error) throw error;
    return (data ?? []).map((s: any) => ({
      id: s.id,
      name: s.name,
      active: s.active,
      must_change_pin: s.must_change_pin,
      created_at: s.created_at,
      roles: (s.user_roles ?? []).map((r: any) => r.role),
    }));
  },
});

export type MovementRow = Movement & {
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
  from?: string;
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
          "*, product:products(name, stock_unit), staff:staff(name), resident:residents(name, room), zone:zones(name), warehouse:warehouses(code, name), supplier:suppliers(name)",
        )
        .order("created_at", { ascending: false })
        .limit(filters.limit ?? 300);
      if (filters.warehouseId) q = q.eq("warehouse_id", filters.warehouseId);
      if (filters.productId) q = q.eq("product_id", filters.productId);
      if (filters.staffId) q = q.eq("staff_id", filters.staffId);
      if (filters.residentId) q = q.eq("resident_id", filters.residentId);
      if (filters.type) q = q.eq("type", filters.type);
      if (filters.from) q = q.gte("created_at", filters.from);
      if (filters.to) q = q.lte("created_at", filters.to);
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
