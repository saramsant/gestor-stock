export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      app_settings: {
        Row: {
          id: boolean
          refrigerated_max_temp: number
          short_expiry_days: number
          updated_at: string
          updated_by_staff_id: string | null
        }
        Insert: {
          id?: boolean
          refrigerated_max_temp?: number
          short_expiry_days?: number
          updated_at?: string
          updated_by_staff_id?: string | null
        }
        Update: {
          id?: boolean
          refrigerated_max_temp?: number
          short_expiry_days?: number
          updated_at?: string
          updated_by_staff_id?: string | null
        }
        Relationships: []
      }
      access_logs: {
        Row: {
          action: string
          created_at: string
          details: Json | null
          id: string
          staff_id: string | null
        }
        Insert: {
          action: string
          created_at?: string
          details?: Json | null
          id?: string
          staff_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          details?: Json | null
          id?: string
          staff_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "access_logs_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      accounting_exports: {
        Row: {
          created_at: string
          exported_by_staff_id: string
          id: string
          note: string | null
          period_from: string | null
          period_to: string | null
          row_count: number
          total_amount: number
        }
        Insert: {
          created_at?: string
          exported_by_staff_id: string
          id?: string
          note?: string | null
          period_from?: string | null
          period_to?: string | null
          row_count?: number
          total_amount?: number
        }
        Update: {
          created_at?: string
          exported_by_staff_id?: string
          id?: string
          note?: string | null
          period_from?: string | null
          period_to?: string | null
          row_count?: number
          total_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "accounting_exports_exported_by_staff_id_fkey"
            columns: ["exported_by_staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      categories: {
        Row: {
          created_at: string
          id: string
          name: string
          warehouse_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          warehouse_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          warehouse_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "categories_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      cleaning_logs: {
        Row: {
          created_at: string
          id: string
          note: string | null
          staff_id: string
          task_id: string
          zone_id: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          note?: string | null
          staff_id: string
          task_id: string
          zone_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          note?: string | null
          staff_id?: string
          task_id?: string
          zone_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cleaning_logs_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cleaning_logs_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "cleaning_tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cleaning_logs_zone_id_fkey"
            columns: ["zone_id"]
            isOneToOne: false
            referencedRelation: "zones"
            referencedColumns: ["id"]
          },
        ]
      }
      cleaning_tasks: {
        Row: {
          active: boolean
          created_at: string
          frequency: string
          id: string
          name: string
          sort_order: number
          zone_id: string | null
        }
        Insert: {
          active?: boolean
          created_at?: string
          frequency?: string
          id?: string
          name: string
          sort_order?: number
          zone_id?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          frequency?: string
          id?: string
          name?: string
          sort_order?: number
          zone_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cleaning_tasks_zone_id_fkey"
            columns: ["zone_id"]
            isOneToOne: false
            referencedRelation: "zones"
            referencedColumns: ["id"]
          },
        ]
      }
      client_ops: {
        Row: {
          created_at: string
          id: string
          kind: string
          result: Json | null
          staff_id: string
        }
        Insert: {
          created_at?: string
          id: string
          kind: string
          result?: Json | null
          staff_id: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          result?: Json | null
          staff_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_ops_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      equipment: {
        Row: {
          active: boolean
          created_at: string
          id: string
          location: string | null
          max_temp: number
          min_temp: number
          name: string
          sort_order: number
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          location?: string | null
          max_temp?: number
          min_temp?: number
          name: string
          sort_order?: number
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          location?: string | null
          max_temp?: number
          min_temp?: number
          name?: string
          sort_order?: number
        }
        Relationships: []
      }
      equipment_temperatures: {
        Row: {
          created_at: string
          equipment_id: string
          id: string
          in_range: boolean
          note: string | null
          staff_id: string
          temperature: number
        }
        Insert: {
          created_at?: string
          equipment_id: string
          id?: string
          in_range?: boolean
          note?: string | null
          staff_id: string
          temperature: number
        }
        Update: {
          created_at?: string
          equipment_id?: string
          id?: string
          in_range?: boolean
          note?: string | null
          staff_id?: string
          temperature?: number
        }
        Relationships: [
          {
            foreignKeyName: "equipment_temperatures_equipment_id_fkey"
            columns: ["equipment_id"]
            isOneToOne: false
            referencedRelation: "equipment"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "equipment_temperatures_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      haccp_non_conformities: {
        Row: {
          corrective_action: string | null
          created_at: string
          description: string
          equipment_id: string | null
          id: string
          product_id: string | null
          reception_id: string | null
          resolved_at: string | null
          resolved_by_staff_id: string | null
          source: string
          staff_id: string
          type: string
          updated_at: string
        }
        Insert: {
          corrective_action?: string | null
          created_at?: string
          description: string
          equipment_id?: string | null
          id?: string
          product_id?: string | null
          reception_id?: string | null
          resolved_at?: string | null
          resolved_by_staff_id?: string | null
          source?: string
          staff_id: string
          type: string
          updated_at?: string
        }
        Update: {
          corrective_action?: string | null
          created_at?: string
          description?: string
          equipment_id?: string | null
          id?: string
          product_id?: string | null
          reception_id?: string | null
          resolved_at?: string | null
          resolved_by_staff_id?: string | null
          source?: string
          staff_id?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "haccp_non_conformities_equipment_id_fkey"
            columns: ["equipment_id"]
            isOneToOne: false
            referencedRelation: "equipment"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "haccp_non_conformities_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_stock"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "haccp_non_conformities_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "haccp_non_conformities_reception_id_fkey"
            columns: ["reception_id"]
            isOneToOne: false
            referencedRelation: "haccp_receptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "haccp_non_conformities_resolved_by_staff_id_fkey"
            columns: ["resolved_by_staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "haccp_non_conformities_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      haccp_receptions: {
        Row: {
          conform: boolean
          corrective_action: string | null
          created_at: string
          expiry_date: string | null
          id: string
          invoice_id: string | null
          lot: string | null
          movement_id: string | null
          note: string | null
          signature_id: string | null
          signed_by_staff_id: string | null
          packaging_status: string
          product_id: string
          signed_at: string
          signed_by_name: string
          staff_id: string
          supplier_id: string | null
          transport_temperature: number | null
        }
        Insert: {
          conform?: boolean
          corrective_action?: string | null
          created_at?: string
          expiry_date?: string | null
          id?: string
          invoice_id?: string | null
          lot?: string | null
          movement_id?: string | null
          note?: string | null
          signature_id?: string | null
          signed_by_staff_id?: string | null
          packaging_status?: string
          product_id: string
          signed_at?: string
          signed_by_name: string
          staff_id: string
          supplier_id?: string | null
          transport_temperature?: number | null
        }
        Update: {
          conform?: boolean
          corrective_action?: string | null
          created_at?: string
          expiry_date?: string | null
          id?: string
          invoice_id?: string | null
          lot?: string | null
          movement_id?: string | null
          note?: string | null
          signature_id?: string | null
          signed_by_staff_id?: string | null
          packaging_status?: string
          product_id?: string
          signed_at?: string
          signed_by_name?: string
          staff_id?: string
          supplier_id?: string | null
          transport_temperature?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "haccp_receptions_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "haccp_receptions_movement_id_fkey"
            columns: ["movement_id"]
            isOneToOne: false
            referencedRelation: "stock_movements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "haccp_receptions_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_stock"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "haccp_receptions_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "haccp_receptions_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "haccp_receptions_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_count_lines: {
        Row: {
          count_id: string
          counted: number | null
          created_at: string
          difference: number | null
          id: string
          product_id: string
          theoretical: number
        }
        Insert: {
          count_id: string
          counted?: number | null
          created_at?: string
          difference?: number | null
          id?: string
          product_id: string
          theoretical: number
        }
        Update: {
          count_id?: string
          counted?: number | null
          created_at?: string
          difference?: number | null
          id?: string
          product_id?: string
          theoretical?: number
        }
        Relationships: [
          {
            foreignKeyName: "inventory_count_lines_count_id_fkey"
            columns: ["count_id"]
            isOneToOne: false
            referencedRelation: "inventory_counts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_count_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_stock"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "inventory_count_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_counts: {
        Row: {
          closed_at: string | null
          created_at: string
          id: string
          note: string | null
          staff_id: string
          started_at: string
          warehouse_id: string
        }
        Insert: {
          closed_at?: string | null
          created_at?: string
          id?: string
          note?: string | null
          staff_id: string
          started_at?: string
          warehouse_id: string
        }
        Update: {
          closed_at?: string | null
          created_at?: string
          id?: string
          note?: string | null
          staff_id?: string
          started_at?: string
          warehouse_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_counts_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_counts_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_items: {
        Row: {
          barcode: string | null
          created_at: string
          description: string
          expiry_date: string | null
          id: string
          invoice_id: string
          lot: string | null
          match_source: string | null
          product_id: string | null
          quantity: number
          status: string
          total_price: number | null
          unit: string
          unit_price: number | null
        }
        Insert: {
          barcode?: string | null
          created_at?: string
          description: string
          expiry_date?: string | null
          id?: string
          invoice_id: string
          lot?: string | null
          match_source?: string | null
          product_id?: string | null
          quantity?: number
          status?: string
          total_price?: number | null
          unit?: string
          unit_price?: number | null
        }
        Update: {
          barcode?: string | null
          created_at?: string
          description?: string
          expiry_date?: string | null
          id?: string
          invoice_id?: string
          lot?: string | null
          match_source?: string | null
          product_id?: string | null
          quantity?: number
          status?: string
          total_price?: number | null
          unit?: string
          unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_stock"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "invoice_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      invoices: {
        Row: {
          accounting_export_id: string | null
          atcud: string | null
          document_type: string | null
          created_at: string
          created_by_staff_id: string
          extracted_json: Json | null
          file_name: string
          file_path: string | null
          file_sha256: string | null
          id: string
          invoice_date: string | null
          invoice_number: string | null
          qr_data: Json | null
          qr_raw: string | null
          status: string
          supplier_id: string | null
          total_amount: number | null
          updated_at: string
        }
        Insert: {
          accounting_export_id?: string | null
          atcud?: string | null
          document_type?: string | null
          created_at?: string
          created_by_staff_id: string
          extracted_json?: Json | null
          file_name: string
          file_path?: string | null
          file_sha256?: string | null
          id?: string
          invoice_date?: string | null
          invoice_number?: string | null
          qr_data?: Json | null
          qr_raw?: string | null
          status?: string
          supplier_id?: string | null
          total_amount?: number | null
          updated_at?: string
        }
        Update: {
          accounting_export_id?: string | null
          atcud?: string | null
          document_type?: string | null
          created_at?: string
          created_by_staff_id?: string
          extracted_json?: Json | null
          file_name?: string
          file_path?: string | null
          file_sha256?: string | null
          id?: string
          invoice_date?: string | null
          invoice_number?: string | null
          qr_data?: Json | null
          qr_raw?: string | null
          status?: string
          supplier_id?: string | null
          total_amount?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoices_accounting_export_id_fkey"
            columns: ["accounting_export_id"]
            isOneToOne: false
            referencedRelation: "accounting_exports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_created_by_staff_id_fkey"
            columns: ["created_by_staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      login_attempts: {
        Row: {
          created_at: string
          device_id: string | null
          id: string
          ip: string
          kind: string
          staff_id: string | null
          success: boolean
        }
        Insert: {
          created_at?: string
          device_id?: string | null
          id?: string
          ip: string
          kind?: string
          staff_id?: string | null
          success?: boolean
        }
        Update: {
          created_at?: string
          device_id?: string | null
          id?: string
          ip?: string
          kind?: string
          staff_id?: string | null
          success?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "login_attempts_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          active: boolean
          barcode: string | null
          category_id: string | null
          consumption_unit: string
          created_at: string
          id: string
          last_price: number | null
          min_stock: number
          name: string
          photo_path: string | null
          purchase_to_stock: number
          purchase_unit: string
          refrigerated: boolean
          requires_expiry: boolean
          requires_lot: boolean
          stock_to_consumption: number
          stock_unit: string
          updated_at: string
          vat_rate: number
          warehouse_id: string
        }
        Insert: {
          active?: boolean
          barcode?: string | null
          category_id?: string | null
          consumption_unit?: string
          created_at?: string
          id?: string
          last_price?: number | null
          min_stock?: number
          name: string
          photo_path?: string | null
          purchase_to_stock?: number
          purchase_unit?: string
          refrigerated?: boolean
          requires_expiry?: boolean
          requires_lot?: boolean
          stock_to_consumption?: number
          stock_unit?: string
          updated_at?: string
          vat_rate?: number
          warehouse_id: string
        }
        Update: {
          active?: boolean
          barcode?: string | null
          category_id?: string | null
          consumption_unit?: string
          created_at?: string
          id?: string
          last_price?: number | null
          min_stock?: number
          name?: string
          photo_path?: string | null
          purchase_to_stock?: number
          purchase_unit?: string
          refrigerated?: boolean
          requires_expiry?: boolean
          requires_lot?: boolean
          stock_to_consumption?: number
          stock_unit?: string
          updated_at?: string
          vat_rate?: number
          warehouse_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      residents: {
        Row: {
          active: boolean
          created_at: string
          id: string
          name: string
          room: string | null
          wing: string | null
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          name: string
          room?: string | null
          wing?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          name?: string
          room?: string | null
          wing?: string | null
        }
        Relationships: []
      }
      staff: {
        Row: {
          active: boolean
          auth_user_id: string | null
          created_at: string
          id: string
          must_change_pin: boolean
          name: string
          phone: string | null
          pin_hash: string
        }
        Insert: {
          active?: boolean
          auth_user_id?: string | null
          created_at?: string
          id?: string
          must_change_pin?: boolean
          name: string
          phone?: string | null
          pin_hash: string
        }
        Update: {
          active?: boolean
          auth_user_id?: string | null
          created_at?: string
          id?: string
          must_change_pin?: boolean
          name?: string
          phone?: string | null
          pin_hash?: string
        }
        Relationships: []
      }
      stock_movements: {
        Row: {
          accounting_export_id: string | null
          batch_id: string | null
          client_op_id: string | null
          created_at: string
          expiry_date: string | null
          id: string
          input_quantity: number
          input_unit: string
          invoice_id: string | null
          lot: string | null
          note: string | null
          over_stock: boolean
          product_id: string
          quantity: number
          resident_id: string | null
          reverses_movement_id: string | null
          staff_id: string
          supplier_id: string | null
          type: Database["public"]["Enums"]["movement_type"]
          unit_price: number | null
          warehouse_id: string
          zone_id: string | null
        }
        Insert: {
          accounting_export_id?: string | null
          batch_id?: string | null
          client_op_id?: string | null
          created_at?: string
          expiry_date?: string | null
          id?: string
          input_quantity: number
          input_unit: string
          invoice_id?: string | null
          lot?: string | null
          note?: string | null
          over_stock?: boolean
          product_id: string
          quantity: number
          resident_id?: string | null
          reverses_movement_id?: string | null
          staff_id: string
          supplier_id?: string | null
          type: Database["public"]["Enums"]["movement_type"]
          unit_price?: number | null
          warehouse_id: string
          zone_id?: string | null
        }
        Update: {
          accounting_export_id?: string | null
          batch_id?: string | null
          client_op_id?: string | null
          created_at?: string
          expiry_date?: string | null
          id?: string
          input_quantity?: number
          input_unit?: string
          invoice_id?: string | null
          lot?: string | null
          note?: string | null
          over_stock?: boolean
          product_id?: string
          quantity?: number
          resident_id?: string | null
          reverses_movement_id?: string | null
          staff_id?: string
          supplier_id?: string | null
          type?: Database["public"]["Enums"]["movement_type"]
          unit_price?: number | null
          warehouse_id?: string
          zone_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_movements_accounting_export_id_fkey"
            columns: ["accounting_export_id"]
            isOneToOne: false
            referencedRelation: "accounting_exports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_stock"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_resident_id_fkey"
            columns: ["resident_id"]
            isOneToOne: false
            referencedRelation: "residents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_zone_id_fkey"
            columns: ["zone_id"]
            isOneToOne: false
            referencedRelation: "zones"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_product_aliases: {
        Row: {
          created_at: string
          description_norm: string
          id: string
          last_used_at: string
          product_id: string
          supplier_id: string | null
          times_used: number
          unit: string | null
        }
        Insert: {
          created_at?: string
          description_norm: string
          id?: string
          last_used_at?: string
          product_id: string
          supplier_id?: string | null
          times_used?: number
          unit?: string | null
        }
        Update: {
          created_at?: string
          description_norm?: string
          id?: string
          last_used_at?: string
          product_id?: string
          supplier_id?: string | null
          times_used?: number
          unit?: string | null
        }
        Relationships: []
      }
      suppliers: {
        Row: {
          active: boolean
          created_at: string
          email: string | null
          id: string
          name: string
          nif: string | null
          notes: string | null
          phone: string | null
        }
        Insert: {
          active?: boolean
          created_at?: string
          email?: string | null
          id?: string
          name: string
          nif?: string | null
          notes?: string | null
          phone?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          email?: string | null
          id?: string
          name?: string
          nif?: string | null
          notes?: string | null
          phone?: string | null
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          staff_id: string
        }
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          staff_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          staff_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_roles_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouses: {
        Row: {
          code: string
          color: string
          id: string
          name: string
          sort_order: number
        }
        Insert: {
          code: string
          color?: string
          id?: string
          name: string
          sort_order?: number
        }
        Update: {
          code?: string
          color?: string
          id?: string
          name?: string
          sort_order?: number
        }
        Relationships: []
      }
      zones: {
        Row: {
          active: boolean
          created_at: string
          id: string
          name: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
    }
    Views: {
      product_stock: {
        Row: {
          product_id: string | null
          stock: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      haccp_sign: { Args: { _pin: string }; Returns: string }
      apply_invoice_extraction: {
        Args: { _data: Json; _invoice_id: string }
        Returns: Json
      }
      can_access_warehouse: {
        Args: { _user_id: string; _warehouse_id: string }
        Returns: boolean
      }
      cancel_invoice: {
        Args: { _invoice_id: string; _reason: string; _step_up: string | null }
        Returns: number
      }
      close_inventory: { Args: { _count_id: string; _step_up: string }; Returns: Json }
      step_up_consume: { Args: { _action: string; _id: string }; Returns: undefined }
      step_up_create: {
        Args: { _action: string; _staff_id: string; _ttl_seconds?: number }
        Returns: { code: string; id: string }[]
      }
      step_up_verify: { Args: { _code: string; _id: string; _staff_id: string }; Returns: string }
      update_haccp_settings: {
        Args: { _max_temp: number; _short_days: number; _step_up: string }
        Returns: undefined
      }
      confirm_invoice: {
        Args: { _haccp?: Json; _header: Json; _invoice_id: string; _items: Json }
        Returns: Json
      }
      create_invoice_draft: {
        Args: {
          _file_name: string
          _file_path?: string
          _file_sha256?: string
          _qr?: Json
          _qr_raw?: string
        }
        Returns: Json
      }
      current_staff_id: { Args: never; Returns: string }
      find_duplicate_invoice: {
        Args: {
          _invoice_id: string
          _invoice_number: string
          _supplier_id?: string
          _supplier_nif?: string
        }
        Returns: {
          file_name: string
          id: string
          invoice_date: string
          invoice_number: string
          status: string
          supplier_name: string
        }[]
      }
      get_product_stock: {
        Args: never
        Returns: {
          product_id: string
          stock: number
        }[]
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      hash_pin: { Args: { _pin: string }; Returns: string }
      pin_in_use: {
        Args: { _exclude_staff?: string; _pin: string }
        Returns: boolean
      }
      record_cleaning: {
        Args: { _client_op_id?: string; _note?: string; _task_ids: string[]; _zone_id?: string }
        Returns: Json
      }
      record_temperature: {
        Args: { _client_op_id?: string; _equipment_id: string; _note?: string; _temperature: number }
        Returns: Json
      }
      register_entry: {
        Args: {
          _expiry?: string
          _haccp?: Json
          _lot?: string
          _note?: string
          _product_id: string
          _quantity: number
          _supplier_id?: string
          _unit?: string
          _unit_price?: number
        }
        Returns: Json
      }
      register_exits: {
        Args: {
          _client_op_id?: string
          _items: Json
          _note?: string
          _resident_id?: string
          _zone_id?: string
        }
        Returns: Json
      }
      stock_of: { Args: { _product_id: string }; Returns: number }
      verify_pin: { Args: { _pin: string }; Returns: string }
    }
    Enums: {
      app_role: "auxiliar" | "cozinha" | "responsavel"
      movement_type: "entrada" | "saida" | "ajuste"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["auxiliar", "cozinha", "responsavel"],
      movement_type: ["entrada", "saida", "ajuste"],
    },
  },
} as const
