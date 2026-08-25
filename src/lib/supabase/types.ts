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
      admin_access_log: {
        Row: {
          actor: string
          id: string
          occurred_at: string
          organization_id: string | null
          purpose: string
          script: string
        }
        Insert: {
          actor: string
          id?: string
          occurred_at?: string
          organization_id?: string | null
          purpose: string
          script: string
        }
        Update: {
          actor?: string
          id?: string
          occurred_at?: string
          organization_id?: string | null
          purpose?: string
          script?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_access_log_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      deletion_requests: {
        Row: {
          cancelled_at: string | null
          executed_at: string | null
          id: string
          requested_at: string
          scheduled_for: string
          status: Database["public"]["Enums"]["deletion_request_status"]
          user_id: string
        }
        Insert: {
          cancelled_at?: string | null
          executed_at?: string | null
          id?: string
          requested_at?: string
          scheduled_for?: string
          status?: Database["public"]["Enums"]["deletion_request_status"]
          user_id: string
        }
        Update: {
          cancelled_at?: string | null
          executed_at?: string | null
          id?: string
          requested_at?: string
          scheduled_for?: string
          status?: Database["public"]["Enums"]["deletion_request_status"]
          user_id?: string
        }
        Relationships: []
      }
      import_jobs: {
        Row: {
          claimed_at: string | null
          claimed_by: string | null
          created_at: string
          error_text: string | null
          extraction_result: Json | null
          field_confidence: Json | null
          file_type: Database["public"]["Enums"]["import_file_type"] | null
          id: string
          invoice_id: string | null
          organization_id: string
          original_filename: string | null
          retry_count: number
          source_path: string | null
          status: Database["public"]["Enums"]["import_job_status"]
        }
        Insert: {
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          error_text?: string | null
          extraction_result?: Json | null
          field_confidence?: Json | null
          file_type?: Database["public"]["Enums"]["import_file_type"] | null
          id?: string
          invoice_id?: string | null
          organization_id: string
          original_filename?: string | null
          retry_count?: number
          source_path?: string | null
          status?: Database["public"]["Enums"]["import_job_status"]
        }
        Update: {
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          error_text?: string | null
          extraction_result?: Json | null
          field_confidence?: Json | null
          file_type?: Database["public"]["Enums"]["import_file_type"] | null
          id?: string
          invoice_id?: string | null
          organization_id?: string
          original_filename?: string | null
          retry_count?: number
          source_path?: string | null
          status?: Database["public"]["Enums"]["import_job_status"]
        }
        Relationships: [
          {
            foreignKeyName: "import_jobs_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_jobs_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_counters: {
        Row: {
          last_value: number
          organization_id: string
          prefix: string
          year: number
        }
        Insert: {
          last_value?: number
          organization_id: string
          prefix: string
          year: number
        }
        Update: {
          last_value?: number
          organization_id?: string
          prefix?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoice_counters_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_items: {
        Row: {
          created_at: string
          description: string
          id: string
          invoice_id: string
          line_net: number
          position: number
          quantity: number
          tax_category: string
          tax_rate: number
          unit_code: string
          unit_price: number
        }
        Insert: {
          created_at?: string
          description: string
          id?: string
          invoice_id: string
          line_net?: number
          position: number
          quantity: number
          tax_category?: string
          tax_rate: number
          unit_code?: string
          unit_price: number
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          invoice_id?: string
          line_net?: number
          position?: number
          quantity?: number
          tax_category?: string
          tax_rate?: number
          unit_code?: string
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoice_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      invoices: {
        Row: {
          artifact_pdf_path: string | null
          artifact_xml_path: string | null
          buyer_address_line1: string | null
          buyer_address_line2: string | null
          buyer_city: string | null
          buyer_country_code: string
          buyer_email: string | null
          buyer_name: string | null
          buyer_postal_code: string | null
          buyer_reference: string | null
          buyer_vat_id: string | null
          cancelled_at: string | null
          cancelled_by_invoice_id: string | null
          cancels_invoice_id: string | null
          created_at: string
          currency: string
          document_type: number
          finalized_at: string | null
          id: string
          is_small_business: boolean
          issue_date: string
          notes: string | null
          number: string | null
          organization_id: string
          output_mode: string
          replaces_invoice_id: string | null
          seller_snapshot: Json | null
          service_date: string | null
          small_business_note: string | null
          spec_version: string | null
          status: Database["public"]["Enums"]["invoice_status"]
          tax_breakdown: Json
          total_gross: number
          total_net: number
          total_tax: number
        }
        Insert: {
          artifact_pdf_path?: string | null
          artifact_xml_path?: string | null
          buyer_address_line1?: string | null
          buyer_address_line2?: string | null
          buyer_city?: string | null
          buyer_country_code?: string
          buyer_email?: string | null
          buyer_name?: string | null
          buyer_postal_code?: string | null
          buyer_reference?: string | null
          buyer_vat_id?: string | null
          cancelled_at?: string | null
          cancelled_by_invoice_id?: string | null
          cancels_invoice_id?: string | null
          created_at?: string
          currency?: string
          document_type?: number
          finalized_at?: string | null
          id?: string
          is_small_business?: boolean
          issue_date?: string
          notes?: string | null
          number?: string | null
          organization_id: string
          output_mode?: string
          replaces_invoice_id?: string | null
          seller_snapshot?: Json | null
          service_date?: string | null
          small_business_note?: string | null
          spec_version?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          tax_breakdown?: Json
          total_gross?: number
          total_net?: number
          total_tax?: number
        }
        Update: {
          artifact_pdf_path?: string | null
          artifact_xml_path?: string | null
          buyer_address_line1?: string | null
          buyer_address_line2?: string | null
          buyer_city?: string | null
          buyer_country_code?: string
          buyer_email?: string | null
          buyer_name?: string | null
          buyer_postal_code?: string | null
          buyer_reference?: string | null
          buyer_vat_id?: string | null
          cancelled_at?: string | null
          cancelled_by_invoice_id?: string | null
          cancels_invoice_id?: string | null
          created_at?: string
          currency?: string
          document_type?: number
          finalized_at?: string | null
          id?: string
          is_small_business?: boolean
          issue_date?: string
          notes?: string | null
          number?: string | null
          organization_id?: string
          output_mode?: string
          replaces_invoice_id?: string | null
          seller_snapshot?: Json | null
          service_date?: string | null
          small_business_note?: string | null
          spec_version?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          tax_breakdown?: Json
          total_gross?: number
          total_net?: number
          total_tax?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoices_cancelled_by_invoice_id_fkey"
            columns: ["organization_id", "cancelled_by_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "invoices_cancels_invoice_id_fkey"
            columns: ["organization_id", "cancels_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "invoices_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_replaces_invoice_id_fkey"
            columns: ["organization_id", "replaces_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      memberships: {
        Row: {
          created_at: string
          organization_id: string
          role: Database["public"]["Enums"]["membership_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          organization_id: string
          role?: Database["public"]["Enums"]["membership_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          organization_id?: string
          role?: Database["public"]["Enums"]["membership_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "memberships_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          created_at: string
          deleted_at: string | null
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          deleted_at?: string | null
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          deleted_at?: string | null
          id?: string
          name?: string
        }
        Relationships: []
      }
      pending_storage_deletions: {
        Row: {
          bucket_id: string
          deleted_at: string | null
          deleted_by: string | null
          id: string
          object_path: string
          organization_id: string
          queued_at: string
          reason: string
        }
        Insert: {
          bucket_id: string
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          object_path: string
          organization_id: string
          queued_at?: string
          reason: string
        }
        Update: {
          bucket_id?: string
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          object_path?: string
          organization_id?: string
          queued_at?: string
          reason?: string
        }
        Relationships: [
          {
            foreignKeyName: "pending_storage_deletions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          city: string | null
          country_code: string
          created_at: string
          invoice_prefix: string
          is_small_business: boolean
          legal_name: string | null
          organization_id: string
          postal_code: string | null
          seller_contact_email: string | null
          seller_contact_name: string | null
          seller_contact_phone: string | null
          small_business_note: string | null
          tax_number: string | null
          vat_id: string | null
        }
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          country_code?: string
          created_at?: string
          invoice_prefix?: string
          is_small_business?: boolean
          legal_name?: string | null
          organization_id: string
          postal_code?: string | null
          seller_contact_email?: string | null
          seller_contact_name?: string | null
          seller_contact_phone?: string | null
          small_business_note?: string | null
          tax_number?: string | null
          vat_id?: string | null
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          country_code?: string
          created_at?: string
          invoice_prefix?: string
          is_small_business?: boolean
          legal_name?: string | null
          organization_id?: string
          postal_code?: string | null
          seller_contact_email?: string | null
          seller_contact_name?: string | null
          seller_contact_phone?: string | null
          small_business_note?: string | null
          tax_number?: string | null
          vat_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      bootstrap_organization: { Args: { p_name?: string }; Returns: string }
      cancel_invoice: {
        Args: {
          p_gate_token?: string
          p_invoice_id: string
          p_storno_invoice_id: string
        }
        Returns: undefined
      }
      claim_import_job: {
        Args: { p_job_id: string; p_lease_seconds?: number; p_worker: string }
        Returns: {
          claimed_at: string | null
          claimed_by: string | null
          created_at: string
          error_text: string | null
          extraction_result: Json | null
          field_confidence: Json | null
          file_type: Database["public"]["Enums"]["import_file_type"] | null
          id: string
          invoice_id: string | null
          organization_id: string
          original_filename: string | null
          retry_count: number
          source_path: string | null
          status: Database["public"]["Enums"]["import_job_status"]
        }
        SetofOptions: {
          from: "*"
          to: "import_jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      finalize_invoice: {
        Args: {
          p_artifact_pdf_path?: string
          p_artifact_xml_path?: string
          p_fingerprint: string
          p_gate_token: string
          p_invoice_id: string
          p_seller_snapshot?: Json
          p_spec_version?: string
          p_tax_breakdown?: Json
          p_total_gross?: number
          p_total_net?: number
          p_total_tax?: number
        }
        Returns: string
      }
      invoice_fingerprint: { Args: { p_invoice_id: string }; Returns: string }
      replace_invoice_items: {
        Args: { p_invoice_id: string; p_items: Json }
        Returns: number
      }
      revenue_series: {
        Args: { p_bucket: string; p_from: string; p_org: string; p_to: string }
        Returns: {
          gross: number
          invoice_count: number
          net: number
          period_start: string
          tax: number
        }[]
      }
      revenue_totals: {
        Args: {
          p_from: string
          p_org: string
          p_search?: string
          p_statuses?: string[]
          p_to: string
        }
        Returns: {
          gross: number
          invoice_count: number
          net: number
          tax: number
        }[]
      }
    }
    Enums: {
      deletion_request_status: "pending" | "cancelled" | "executed"
      import_file_type: "pdf" | "markdown"
      import_job_status:
        | "uploaded"
        | "parsing"
        | "extracting"
        | "extracted"
        | "failed"
        | "confirmed"
      invoice_status: "draft" | "finalized" | "cancelled"
      membership_role: "owner" | "member"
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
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
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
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
      deletion_request_status: ["pending", "cancelled", "executed"],
      import_file_type: ["pdf", "markdown"],
      import_job_status: [
        "uploaded",
        "parsing",
        "extracting",
        "extracted",
        "failed",
        "confirmed",
      ],
      invoice_status: ["draft", "finalized", "cancelled"],
      membership_role: ["owner", "member"],
    },
  },
} as const
