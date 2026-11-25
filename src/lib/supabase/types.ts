export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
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
      datev_accounting_log: {
        Row: {
          action: string
          changed_at: string
          changed_by: string | null
          id: string
          new_values: Json | null
          old_values: Json | null
          organization_id: string
          subject: string
          subject_id: string
        }
        Insert: {
          action: string
          changed_at?: string
          changed_by?: string | null
          id?: string
          new_values?: Json | null
          old_values?: Json | null
          organization_id: string
          subject: string
          subject_id: string
        }
        Update: {
          action?: string
          changed_at?: string
          changed_by?: string | null
          id?: string
          new_values?: Json | null
          old_values?: Json | null
          organization_id?: string
          subject?: string
          subject_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "datev_accounting_log_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      datev_export_items: {
        Row: {
          creditor_account: string
          datev_document_id: string
          expense_account: string
          export_id: string
          gross_total: number
          id: string
          incoming_invoice_id: string
          organization_id: string
        }
        Insert: {
          creditor_account: string
          datev_document_id: string
          expense_account: string
          export_id: string
          gross_total: number
          id?: string
          incoming_invoice_id: string
          organization_id: string
        }
        Update: {
          creditor_account?: string
          datev_document_id?: string
          expense_account?: string
          export_id?: string
          gross_total?: number
          id?: string
          incoming_invoice_id?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "datev_export_items_export_id_organization_id_fkey"
            columns: ["export_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "datev_exports"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "datev_export_items_incoming_invoice_id_organization_id_fkey"
            columns: ["incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "datev_export_items_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      datev_export_uploads: {
        Row: {
          abandoned_at: string | null
          export_id: string
          organization_id: string
          reserved_at: string
          reserved_by: string
        }
        Insert: {
          abandoned_at?: string | null
          export_id: string
          organization_id: string
          reserved_at?: string
          reserved_by: string
        }
        Update: {
          abandoned_at?: string | null
          export_id?: string
          organization_id?: string
          reserved_at?: string
          reserved_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "datev_export_uploads_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      datev_exports: {
        Row: {
          created_at: string
          created_by: string | null
          format_version: string
          gross_total: number
          id: string
          item_count: number
          organization_id: string
          settings: NonNullable<Json>
          storage_path: string
          tax_key_version: string
          zip_sha256: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          format_version: string
          gross_total: number
          id: string
          item_count: number
          organization_id: string
          settings: NonNullable<Json>
          storage_path: string
          tax_key_version: string
          zip_sha256: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          format_version?: string
          gross_total?: number
          id?: string
          item_count?: number
          organization_id?: string
          settings?: NonNullable<Json>
          storage_path?: string
          tax_key_version?: string
          zip_sha256?: string
        }
        Relationships: [
          {
            foreignKeyName: "datev_exports_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      datev_settings: {
        Row: {
          chart_of_accounts: string
          client_number: number
          consultant_number: number
          fiscal_year_start: string
          gl_account_length: number
          organization_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          chart_of_accounts: string
          client_number: number
          consultant_number: number
          fiscal_year_start: string
          gl_account_length: number
          organization_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          chart_of_accounts?: string
          client_number?: number
          consultant_number?: number
          fiscal_year_start?: string
          gl_account_length?: number
          organization_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "datev_settings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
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
      deletion_run_log: {
        Row: {
          blocked_shared: number
          drafts_deleted: number
          id: string
          import_jobs_deleted: number
          organizations: number
          ran_at: string
          requests_executed: number
          requests_overdue: number
          storage_open: number
          storage_paths_queued: number
        }
        Insert: {
          blocked_shared: number
          drafts_deleted: number
          id?: string
          import_jobs_deleted: number
          organizations: number
          ran_at?: string
          requests_executed: number
          requests_overdue: number
          storage_open: number
          storage_paths_queued: number
        }
        Update: {
          blocked_shared?: number
          drafts_deleted?: number
          id?: string
          import_jobs_deleted?: number
          organizations?: number
          ran_at?: string
          requests_executed?: number
          requests_overdue?: number
          storage_open?: number
          storage_paths_queued?: number
        }
        Relationships: []
      }
      document_dispatch_log: {
        Row: {
          created_at: string
          created_by: string
          event: string
          format: string | null
          id: number
          invoice_id: string | null
          organization_id: string
          quote_id: string | null
          way: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string
          event: string
          format?: string | null
          id?: never
          invoice_id?: string | null
          organization_id: string
          quote_id?: string | null
          way?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string
          event?: string
          format?: string | null
          id?: never
          invoice_id?: string | null
          organization_id?: string
          quote_id?: string | null
          way?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "dispatch_invoice_same_tenant"
            columns: ["organization_id", "invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "dispatch_quote_same_tenant"
            columns: ["organization_id", "quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "document_dispatch_log_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      import_jobs: {
        Row: {
          claimed_at: string | null
          claimed_by: string | null
          created_at: string
          error_code: string | null
          error_text: string | null
          extraction_result: Json | null
          field_confidence: Json | null
          file_sha256: string | null
          file_type: Database["public"]["Enums"]["import_file_type"] | null
          id: string
          incoming_invoice_id: string | null
          invoice_id: string | null
          kind: Database["public"]["Enums"]["import_job_kind"]
          organization_id: string
          origin: string
          original_filename: string | null
          restart_count: number
          retry_count: number
          source_path: string | null
          status: Database["public"]["Enums"]["import_job_status"]
          worker_route: string | null
        }
        Insert: {
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          error_code?: string | null
          error_text?: string | null
          extraction_result?: Json | null
          field_confidence?: Json | null
          file_sha256?: string | null
          file_type?: Database["public"]["Enums"]["import_file_type"] | null
          id?: string
          incoming_invoice_id?: string | null
          invoice_id?: string | null
          kind?: Database["public"]["Enums"]["import_job_kind"]
          organization_id: string
          origin?: string
          original_filename?: string | null
          restart_count?: number
          retry_count?: number
          source_path?: string | null
          status?: Database["public"]["Enums"]["import_job_status"]
          worker_route?: string | null
        }
        Update: {
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          error_code?: string | null
          error_text?: string | null
          extraction_result?: Json | null
          field_confidence?: Json | null
          file_sha256?: string | null
          file_type?: Database["public"]["Enums"]["import_file_type"] | null
          id?: string
          incoming_invoice_id?: string | null
          invoice_id?: string | null
          kind?: Database["public"]["Enums"]["import_job_kind"]
          organization_id?: string
          origin?: string
          original_filename?: string | null
          restart_count?: number
          retry_count?: number
          source_path?: string | null
          status?: Database["public"]["Enums"]["import_job_status"]
          worker_route?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "import_jobs_incoming_invoice_id_fkey"
            columns: ["incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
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
      incoming_invoice_accounts: {
        Row: {
          creditor_account: string | null
          expense_account: string | null
          incoming_invoice_id: string
          organization_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          creditor_account?: string | null
          expense_account?: string | null
          incoming_invoice_id: string
          organization_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          creditor_account?: string | null
          expense_account?: string | null
          incoming_invoice_id?: string
          organization_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "incoming_invoice_accounts_incoming_invoice_id_organization_fkey"
            columns: ["incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "incoming_invoice_accounts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      incoming_invoice_edits: {
        Row: {
          changes: NonNullable<Json>
          edited_at: string
          edited_by: string
          id: string
          incoming_invoice_id: string
          organization_id: string
        }
        Insert: {
          changes: NonNullable<Json>
          edited_at?: string
          edited_by: string
          id?: string
          incoming_invoice_id: string
          organization_id: string
        }
        Update: {
          changes?: NonNullable<Json>
          edited_at?: string
          edited_by?: string
          id?: string
          incoming_invoice_id?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "incoming_invoice_edits_incoming_invoice_id_organization_id_fkey"
            columns: ["incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      incoming_invoice_findings: {
        Row: {
          acknowledged_at: string | null
          acknowledged_by: string | null
          code: string
          created_at: string
          field_path: string | null
          finding_type: Database["public"]["Enums"]["incoming_finding_type"]
          id: string
          incoming_invoice_id: string
          legal_basis: string | null
          organization_id: string
          related_incoming_invoice_id: string | null
          related_purchase_order_id: string | null
          severity: Database["public"]["Enums"]["incoming_finding_severity"]
        }
        Insert: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          code: string
          created_at?: string
          field_path?: string | null
          finding_type: Database["public"]["Enums"]["incoming_finding_type"]
          id?: string
          incoming_invoice_id: string
          legal_basis?: string | null
          organization_id: string
          related_incoming_invoice_id?: string | null
          related_purchase_order_id?: string | null
          severity: Database["public"]["Enums"]["incoming_finding_severity"]
        }
        Update: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          code?: string
          created_at?: string
          field_path?: string | null
          finding_type?: Database["public"]["Enums"]["incoming_finding_type"]
          id?: string
          incoming_invoice_id?: string
          legal_basis?: string | null
          organization_id?: string
          related_incoming_invoice_id?: string | null
          related_purchase_order_id?: string | null
          severity?: Database["public"]["Enums"]["incoming_finding_severity"]
        }
        Relationships: [
          {
            foreignKeyName: "incoming_findings_related_po_fk"
            columns: ["related_purchase_order_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "purchase_orders"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "incoming_invoice_findings_incoming_invoice_id_organization_fkey"
            columns: ["incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "incoming_invoice_findings_related_incoming_invoice_id_orga_fkey"
            columns: ["related_incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      incoming_invoice_lines: {
        Row: {
          allowance_total: number | null
          article_number: string | null
          charge_total: number | null
          created_at: string
          description: string
          id: string
          incoming_invoice_id: string
          line_net: number | null
          order_line_reference: string | null
          organization_id: string
          position: number
          price_base_quantity: number | null
          quantity: number | null
          tax_category: string | null
          tax_rate: number | null
          unit_code: string | null
          unit_price: number | null
        }
        Insert: {
          allowance_total?: number | null
          article_number?: string | null
          charge_total?: number | null
          created_at?: string
          description: string
          id?: string
          incoming_invoice_id: string
          line_net?: number | null
          order_line_reference?: string | null
          organization_id: string
          position: number
          price_base_quantity?: number | null
          quantity?: number | null
          tax_category?: string | null
          tax_rate?: number | null
          unit_code?: string | null
          unit_price?: number | null
        }
        Update: {
          allowance_total?: number | null
          article_number?: string | null
          charge_total?: number | null
          created_at?: string
          description?: string
          id?: string
          incoming_invoice_id?: string
          line_net?: number | null
          order_line_reference?: string | null
          organization_id?: string
          position?: number
          price_base_quantity?: number | null
          quantity?: number | null
          tax_category?: string | null
          tax_rate?: number | null
          unit_code?: string | null
          unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "incoming_invoice_lines_incoming_invoice_id_organization_id_fkey"
            columns: ["incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      incoming_invoice_manual_bookings: {
        Row: {
          booked_at: string
          booked_by: string | null
          incoming_invoice_id: string
          note: string
          organization_id: string
          reason: string
        }
        Insert: {
          booked_at?: string
          booked_by?: string | null
          incoming_invoice_id: string
          note: string
          organization_id: string
          reason: string
        }
        Update: {
          booked_at?: string
          booked_by?: string | null
          incoming_invoice_id?: string
          note?: string
          organization_id?: string
          reason?: string
        }
        Relationships: [
          {
            foreignKeyName: "incoming_invoice_manual_booki_incoming_invoice_id_organiza_fkey"
            columns: ["incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "incoming_invoice_manual_bookings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      incoming_invoice_po_matches: {
        Row: {
          created_at: string
          id: string
          incoming_invoice_id: string
          incoming_invoice_line_id: string
          matched_by: string
          organization_id: string
          purchase_order_line_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          incoming_invoice_id: string
          incoming_invoice_line_id: string
          matched_by: string
          organization_id: string
          purchase_order_line_id: string
        }
        Update: {
          created_at?: string
          id?: string
          incoming_invoice_id?: string
          incoming_invoice_line_id?: string
          matched_by?: string
          organization_id?: string
          purchase_order_line_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "incoming_invoice_po_matches_incoming_invoice_id_organizati_fkey"
            columns: ["incoming_invoice_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "incoming_invoice_po_matches_incoming_invoice_line_id_organ_fkey"
            columns: ["incoming_invoice_line_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoice_lines"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "incoming_invoice_po_matches_purchase_order_line_id_organiz_fkey"
            columns: ["purchase_order_line_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "purchase_order_lines"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      incoming_invoices: {
        Row: {
          buyer_address_line1: string | null
          buyer_address_line2: string | null
          buyer_city: string | null
          buyer_country_code: string | null
          buyer_name: string | null
          buyer_postal_code: string | null
          buyer_reference: string | null
          buyer_vat_id: string | null
          checked_at: string | null
          checks_stale: boolean
          created_at: string
          currency: string
          datev_document_id: string
          document_allowance_charges: Json | null
          document_allowance_total: number | null
          document_charge_total: number | null
          document_due_payable: number | null
          document_grand_total: number | null
          document_line_total: number | null
          document_prepaid_amount: number | null
          document_rounding_amount: number | null
          document_tax_basis_total: number | null
          document_tax_total: number | null
          document_type: number
          duplicate_of_id: string | null
          exported_at: string | null
          external_number: string | null
          external_number_normalized: string | null
          field_confidence: Json | null
          file_sha256: string | null
          id: string
          issue_date: string | null
          organization_id: string
          po_assignment: string | null
          po_match_status: Database["public"]["Enums"]["po_match_status"] | null
          profile_id: string | null
          purchase_order_id: string | null
          purchase_order_reference: string | null
          received_at: string
          rejected_at: string | null
          rejected_by: string | null
          rejection_note: string | null
          rejection_reason:
            | Database["public"]["Enums"]["incoming_rejection_reason"]
            | null
          reviewed_at: string | null
          reviewed_by: string | null
          service_date: string | null
          service_period_end: string | null
          service_period_start: string | null
          source: Database["public"]["Enums"]["incoming_invoice_source"]
          source_snapshot: Json | null
          status: Database["public"]["Enums"]["incoming_invoice_status"]
          supplier_address_line1: string | null
          supplier_address_line2: string | null
          supplier_city: string | null
          supplier_country_code: string | null
          supplier_iban: string | null
          supplier_id: string | null
          supplier_key: string | null
          supplier_name: string | null
          supplier_postal_code: string | null
          supplier_tax_number: string | null
          supplier_vat_id: string | null
          tax_breakdown: Json | null
          validated_at: string | null
        }
        Insert: {
          buyer_address_line1?: string | null
          buyer_address_line2?: string | null
          buyer_city?: string | null
          buyer_country_code?: string | null
          buyer_name?: string | null
          buyer_postal_code?: string | null
          buyer_reference?: string | null
          buyer_vat_id?: string | null
          checked_at?: string | null
          checks_stale?: boolean
          created_at?: string
          currency?: string
          datev_document_id?: string
          document_allowance_charges?: Json | null
          document_allowance_total?: number | null
          document_charge_total?: number | null
          document_due_payable?: number | null
          document_grand_total?: number | null
          document_line_total?: number | null
          document_prepaid_amount?: number | null
          document_rounding_amount?: number | null
          document_tax_basis_total?: number | null
          document_tax_total?: number | null
          document_type?: number
          duplicate_of_id?: string | null
          exported_at?: string | null
          external_number?: string | null
          external_number_normalized?: string | null
          field_confidence?: Json | null
          file_sha256?: string | null
          id?: string
          issue_date?: string | null
          organization_id: string
          po_assignment?: string | null
          po_match_status?:
            | Database["public"]["Enums"]["po_match_status"]
            | null
          profile_id?: string | null
          purchase_order_id?: string | null
          purchase_order_reference?: string | null
          received_at?: string
          rejected_at?: string | null
          rejected_by?: string | null
          rejection_note?: string | null
          rejection_reason?:
            | Database["public"]["Enums"]["incoming_rejection_reason"]
            | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          service_date?: string | null
          service_period_end?: string | null
          service_period_start?: string | null
          source: Database["public"]["Enums"]["incoming_invoice_source"]
          source_snapshot?: Json | null
          status?: Database["public"]["Enums"]["incoming_invoice_status"]
          supplier_address_line1?: string | null
          supplier_address_line2?: string | null
          supplier_city?: string | null
          supplier_country_code?: string | null
          supplier_iban?: string | null
          supplier_id?: string | null
          supplier_key?: string | null
          supplier_name?: string | null
          supplier_postal_code?: string | null
          supplier_tax_number?: string | null
          supplier_vat_id?: string | null
          tax_breakdown?: Json | null
          validated_at?: string | null
        }
        Update: {
          buyer_address_line1?: string | null
          buyer_address_line2?: string | null
          buyer_city?: string | null
          buyer_country_code?: string | null
          buyer_name?: string | null
          buyer_postal_code?: string | null
          buyer_reference?: string | null
          buyer_vat_id?: string | null
          checked_at?: string | null
          checks_stale?: boolean
          created_at?: string
          currency?: string
          datev_document_id?: string
          document_allowance_charges?: Json | null
          document_allowance_total?: number | null
          document_charge_total?: number | null
          document_due_payable?: number | null
          document_grand_total?: number | null
          document_line_total?: number | null
          document_prepaid_amount?: number | null
          document_rounding_amount?: number | null
          document_tax_basis_total?: number | null
          document_tax_total?: number | null
          document_type?: number
          duplicate_of_id?: string | null
          exported_at?: string | null
          external_number?: string | null
          external_number_normalized?: string | null
          field_confidence?: Json | null
          file_sha256?: string | null
          id?: string
          issue_date?: string | null
          organization_id?: string
          po_assignment?: string | null
          po_match_status?:
            | Database["public"]["Enums"]["po_match_status"]
            | null
          profile_id?: string | null
          purchase_order_id?: string | null
          purchase_order_reference?: string | null
          received_at?: string
          rejected_at?: string | null
          rejected_by?: string | null
          rejection_note?: string | null
          rejection_reason?:
            | Database["public"]["Enums"]["incoming_rejection_reason"]
            | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          service_date?: string | null
          service_period_end?: string | null
          service_period_start?: string | null
          source?: Database["public"]["Enums"]["incoming_invoice_source"]
          source_snapshot?: Json | null
          status?: Database["public"]["Enums"]["incoming_invoice_status"]
          supplier_address_line1?: string | null
          supplier_address_line2?: string | null
          supplier_city?: string | null
          supplier_country_code?: string | null
          supplier_iban?: string | null
          supplier_id?: string | null
          supplier_key?: string | null
          supplier_name?: string | null
          supplier_postal_code?: string | null
          supplier_tax_number?: string | null
          supplier_vat_id?: string | null
          tax_breakdown?: Json | null
          validated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "incoming_invoices_duplicate_of_fk"
            columns: ["duplicate_of_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "incoming_invoices"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "incoming_invoices_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incoming_invoices_purchase_order_fk"
            columns: ["purchase_order_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "purchase_orders"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "incoming_invoices_supplier_id_fkey"
            columns: ["supplier_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      invoice_artifact_confirmations: {
        Row: {
          confirmed_at: string
          confirmed_by: string
          invoice_id: string
          kind: string
          organization_id: string
          sha256: string
        }
        Insert: {
          confirmed_at?: string
          confirmed_by: string
          invoice_id: string
          kind: string
          organization_id: string
          sha256: string
        }
        Update: {
          confirmed_at?: string
          confirmed_by?: string
          invoice_id?: string
          kind?: string
          organization_id?: string
          sha256?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_artifact_confirmations_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_artifact_confirmations_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_artifact_quarantine: {
        Row: {
          flagged_at: string
          flagged_by: string
          id: number
          invoice_id: string
          kind: string
          observed_sha256: string
          organization_id: string
        }
        Insert: {
          flagged_at?: string
          flagged_by: string
          id?: never
          invoice_id: string
          kind: string
          observed_sha256: string
          organization_id: string
        }
        Update: {
          flagged_at?: string
          flagged_by?: string
          id?: never
          invoice_id?: string
          kind?: string
          observed_sha256?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_artifact_quarantine_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_artifact_quarantine_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_artifact_uploads: {
        Row: {
          id: number
          invoice_id: string
          kind: string
          organization_id: string
          reserved_at: string
          reserved_by: string
          sha256: string
        }
        Insert: {
          id?: never
          invoice_id: string
          kind: string
          organization_id: string
          reserved_at?: string
          reserved_by: string
          sha256: string
        }
        Update: {
          id?: never
          invoice_id?: string
          kind?: string
          organization_id?: string
          reserved_at?: string
          reserved_by?: string
          sha256?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_artifact_uploads_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_artifact_uploads_organization_id_fkey"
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
          quote_id: string | null
          replaces_invoice_id: string | null
          seller_snapshot: Json | null
          service_date: string | null
          small_business_note: string | null
          spec_version: string | null
          status: Database["public"]["Enums"]["invoice_status"]
          tax_breakdown: NonNullable<Json>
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
          quote_id?: string | null
          replaces_invoice_id?: string | null
          seller_snapshot?: Json | null
          service_date?: string | null
          small_business_note?: string | null
          spec_version?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          tax_breakdown?: NonNullable<Json>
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
          quote_id?: string | null
          replaces_invoice_id?: string | null
          seller_snapshot?: Json | null
          service_date?: string | null
          small_business_note?: string | null
          spec_version?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          tax_breakdown?: NonNullable<Json>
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
            foreignKeyName: "invoices_quote_same_tenant"
            columns: ["organization_id", "quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["organization_id", "id"]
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
      mail_settings: {
        Row: {
          default_way: string
          invoice_body: string | null
          invoice_subject: string | null
          organization_id: string
          quote_body: string | null
          quote_subject: string | null
          updated_at: string
        }
        Insert: {
          default_way?: string
          invoice_body?: string | null
          invoice_subject?: string | null
          organization_id: string
          quote_body?: string | null
          quote_subject?: string | null
          updated_at?: string
        }
        Update: {
          default_way?: string
          invoice_body?: string | null
          invoice_subject?: string | null
          organization_id?: string
          quote_body?: string | null
          quote_subject?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mail_settings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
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
      purchase_order_lines: {
        Row: {
          article_number: string | null
          description: string
          id: string
          line_number: number
          organization_id: string
          purchase_order_id: string
          quantity: number
          tax_rate: number | null
          unit_code: string | null
          unit_price: number
        }
        Insert: {
          article_number?: string | null
          description: string
          id?: string
          line_number: number
          organization_id: string
          purchase_order_id: string
          quantity: number
          tax_rate?: number | null
          unit_code?: string | null
          unit_price: number
        }
        Update: {
          article_number?: string | null
          description?: string
          id?: string
          line_number?: number
          organization_id?: string
          purchase_order_id?: string
          quantity?: number
          tax_rate?: number | null
          unit_code?: string | null
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "purchase_order_lines_purchase_order_id_organization_id_fkey"
            columns: ["purchase_order_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "purchase_orders"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      purchase_order_sync_runs: {
        Row: {
          created_by: string | null
          id: string
          orders_created: number
          orders_rejected: number
          orders_unchanged: number
          orders_updated: number
          organization_id: string
          problems: NonNullable<Json>
          rows_total: number
          source: string
          started_at: string
        }
        Insert: {
          created_by?: string | null
          id?: string
          orders_created?: number
          orders_rejected?: number
          orders_unchanged?: number
          orders_updated?: number
          organization_id: string
          problems?: NonNullable<Json>
          rows_total?: number
          source: string
          started_at?: string
        }
        Update: {
          created_by?: string | null
          id?: string
          orders_created?: number
          orders_rejected?: number
          orders_unchanged?: number
          orders_updated?: number
          organization_id?: string
          problems?: NonNullable<Json>
          rows_total?: number
          source?: string
          started_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_order_sync_runs_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_order_tolerance_log: {
        Row: {
          changed_at: string
          changed_by: string | null
          id: string
          new_values: NonNullable<Json>
          old_values: Json | null
          organization_id: string
        }
        Insert: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          new_values: NonNullable<Json>
          old_values?: Json | null
          organization_id: string
        }
        Update: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          new_values?: NonNullable<Json>
          old_values?: Json | null
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_order_tolerance_log_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_order_tolerances: {
        Row: {
          organization_id: string
          price_absolute: number
          price_relative: number
          quantity_relative: number
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          price_absolute?: number
          price_relative?: number
          quantity_relative?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          price_absolute?: number
          price_relative?: number
          quantity_relative?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_order_tolerances_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_orders: {
        Row: {
          created_at: string
          external_id: string
          id: string
          order_date: string | null
          order_number: string
          order_number_normalized: string
          organization_id: string
          source: string
          status: Database["public"]["Enums"]["purchase_order_status"]
          supplier_key: string
          supplier_name: string | null
          supplier_vat_id: string | null
          synced_at: string
        }
        Insert: {
          created_at?: string
          external_id: string
          id?: string
          order_date?: string | null
          order_number: string
          order_number_normalized: string
          organization_id: string
          source: string
          status?: Database["public"]["Enums"]["purchase_order_status"]
          supplier_key: string
          supplier_name?: string | null
          supplier_vat_id?: string | null
          synced_at?: string
        }
        Update: {
          created_at?: string
          external_id?: string
          id?: string
          order_date?: string | null
          order_number?: string
          order_number_normalized?: string
          organization_id?: string
          source?: string
          status?: Database["public"]["Enums"]["purchase_order_status"]
          supplier_key?: string
          supplier_name?: string | null
          supplier_vat_id?: string | null
          synced_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_orders_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_counters: {
        Row: {
          last_value: number
          organization_id: string
          year: number
        }
        Insert: {
          last_value?: number
          organization_id: string
          year: number
        }
        Update: {
          last_value?: number
          organization_id?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "quote_counters_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_items: {
        Row: {
          created_at: string
          description: string
          id: string
          line_net: number
          position: number
          quantity: number
          quote_id: string
          tax_category: string
          tax_rate: number
          unit_code: string
          unit_price: number
        }
        Insert: {
          created_at?: string
          description: string
          id?: string
          line_net?: number
          position: number
          quantity: number
          quote_id: string
          tax_category?: string
          tax_rate: number
          unit_code?: string
          unit_price: number
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          line_net?: number
          position?: number
          quantity?: number
          quote_id?: string
          tax_category?: string
          tax_rate?: number
          unit_code?: string
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "quote_items_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_pdf_uploads: {
        Row: {
          id: number
          organization_id: string
          quote_id: string
          reserved_at: string
          reserved_by: string
          sha256: string
        }
        Insert: {
          id?: never
          organization_id: string
          quote_id: string
          reserved_at?: string
          reserved_by: string
          sha256: string
        }
        Update: {
          id?: never
          organization_id?: string
          quote_id?: string
          reserved_at?: string
          reserved_by?: string
          sha256?: string
        }
        Relationships: [
          {
            foreignKeyName: "quote_pdf_uploads_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quote_pdf_uploads_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      quotes: {
        Row: {
          buyer_address_line1: string | null
          buyer_address_line2: string | null
          buyer_city: string | null
          buyer_country_code: string
          buyer_email: string | null
          buyer_name: string | null
          buyer_postal_code: string | null
          buyer_reference: string | null
          buyer_vat_id: string | null
          created_at: string
          currency: string
          decided_at: string | null
          id: string
          intro: string | null
          is_small_business: boolean
          issue_date: string
          notes: string | null
          number: string | null
          numbered_at: string | null
          organization_id: string
          pdf_path: string | null
          pdf_sha256: string | null
          sent_at: string | null
          small_business_note: string | null
          status: string
          supersedes_quote_id: string | null
          tax_breakdown: NonNullable<Json>
          total_gross: number
          total_net: number
          total_tax: number
          valid_until: string
        }
        Insert: {
          buyer_address_line1?: string | null
          buyer_address_line2?: string | null
          buyer_city?: string | null
          buyer_country_code?: string
          buyer_email?: string | null
          buyer_name?: string | null
          buyer_postal_code?: string | null
          buyer_reference?: string | null
          buyer_vat_id?: string | null
          created_at?: string
          currency?: string
          decided_at?: string | null
          id?: string
          intro?: string | null
          is_small_business?: boolean
          issue_date?: string
          notes?: string | null
          number?: string | null
          numbered_at?: string | null
          organization_id: string
          pdf_path?: string | null
          pdf_sha256?: string | null
          sent_at?: string | null
          small_business_note?: string | null
          status?: string
          supersedes_quote_id?: string | null
          tax_breakdown?: NonNullable<Json>
          total_gross?: number
          total_net?: number
          total_tax?: number
          valid_until: string
        }
        Update: {
          buyer_address_line1?: string | null
          buyer_address_line2?: string | null
          buyer_city?: string | null
          buyer_country_code?: string
          buyer_email?: string | null
          buyer_name?: string | null
          buyer_postal_code?: string | null
          buyer_reference?: string | null
          buyer_vat_id?: string | null
          created_at?: string
          currency?: string
          decided_at?: string | null
          id?: string
          intro?: string | null
          is_small_business?: boolean
          issue_date?: string
          notes?: string | null
          number?: string | null
          numbered_at?: string | null
          organization_id?: string
          pdf_path?: string | null
          pdf_sha256?: string | null
          sent_at?: string | null
          small_business_note?: string | null
          status?: string
          supersedes_quote_id?: string | null
          tax_breakdown?: NonNullable<Json>
          total_gross?: number
          total_net?: number
          total_tax?: number
          valid_until?: string
        }
        Relationships: [
          {
            foreignKeyName: "quotes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_supersedes_same_tenant"
            columns: ["organization_id", "supersedes_quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      supplier_accounts: {
        Row: {
          creditor_account: string
          expense_account: string
          organization_id: string
          supplier_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          creditor_account: string
          expense_account: string
          organization_id: string
          supplier_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          creditor_account?: string
          expense_account?: string
          organization_id?: string
          supplier_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "supplier_accounts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_accounts_supplier_id_organization_id_fkey"
            columns: ["supplier_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      suppliers: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          city: string | null
          country_code: string | null
          created_at: string
          iban: string | null
          id: string
          name: string
          organization_id: string
          postal_code: string | null
          supplier_key: string
          tax_number: string | null
          vat_id: string | null
        }
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          country_code?: string | null
          created_at?: string
          iban?: string | null
          id?: string
          name: string
          organization_id: string
          postal_code?: string | null
          supplier_key: string
          tax_number?: string | null
          vat_id?: string | null
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          country_code?: string | null
          created_at?: string
          iban?: string | null
          id?: string
          name?: string
          organization_id?: string
          postal_code?: string | null
          supplier_key?: string
          tax_number?: string | null
          vat_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "suppliers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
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
      abandon_datev_export_upload: {
        Args: {
          p_export_id: string
          p_gate_token: string
          p_organization_id: string
        }
        Returns: boolean
      }
      apply_incoming_checks: {
        Args: {
          p_duplicate_of_id: string
          p_findings: Json
          p_gate_token: string
          p_invoice_id: string
        }
        Returns: Database["public"]["Enums"]["incoming_invoice_status"]
      }
      apply_incoming_validation: {
        Args: {
          p_findings: Json
          p_gate_token: string
          p_invoice: Json
          p_invoice_id: string
          p_lines: Json
        }
        Returns: undefined
      }
      apply_po_match: {
        Args: {
          p_assignment: string
          p_findings: Json
          p_gate_token: string
          p_invoice_id: string
          p_match_status: string
          p_matches: Json
          p_purchase_order_id: string
        }
        Returns: undefined
      }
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
          error_code: string | null
          error_text: string | null
          extraction_result: Json | null
          field_confidence: Json | null
          file_sha256: string | null
          file_type: Database["public"]["Enums"]["import_file_type"] | null
          id: string
          incoming_invoice_id: string | null
          invoice_id: string | null
          kind: Database["public"]["Enums"]["import_job_kind"]
          organization_id: string
          original_filename: string | null
          restart_count: number
          retry_count: number
          source_path: string | null
          status: Database["public"]["Enums"]["import_job_status"]
          worker_route: string | null
        }
        SetofOptions: {
          from: "*"
          to: "import_jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      confirm_invoice_artifact: {
        Args: {
          p_gate_token: string
          p_invoice_id: string
          p_kind: string
          p_sha256: string
        }
        Returns: undefined
      }
      confirm_quote_pdf: {
        Args: { p_gate_token: string; p_quote_id: string; p_sha256: string }
        Returns: undefined
      }
      consume_auth_attempt: {
        Args: { p_key_hash: string; p_scope: string }
        Returns: Json
      }
      consume_rate_limit: { Args: { p_scope: string }; Returns: Json }
      export_incoming_invoices: {
        Args: {
          p_export_id: string
          p_format_version: string
          p_gate_token: string
          p_gross_total: number
          p_items: Json
          p_organization_id: string
          p_tax_key_version: string
          p_zip_sha256: string
        }
        Returns: Json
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
      invoice_artifact_reference_hashes: {
        Args: { p_invoice_id: string; p_kind: string }
        Returns: string[]
      }
      invoice_fingerprint: { Args: { p_invoice_id: string }; Returns: string }
      issue_quote: { Args: { p_quote_id: string }; Returns: string }
      list_datev_orphan_uploads: {
        Args: { p_organization_id: string }
        Returns: string[]
      }
      persist_incoming_extraction: {
        Args: {
          p_file_sha256: string
          p_invoice: Json
          p_job_id: string
          p_lines: Json
          p_supplier: Json
          p_worker: string
        }
        Returns: Json
      }
      persist_incoming_invoice: {
        Args: {
          p_file_sha256: string
          p_gate_token: string
          p_invoice: Json
          p_job_id: string
          p_lines: Json
          p_supplier: Json
        }
        Returns: Json
      }
      replace_invoice_items: {
        Args: { p_invoice_id: string; p_items: Json }
        Returns: number
      }
      replace_quote_items: {
        Args: { p_items: Json; p_quote_id: string }
        Returns: number
      }
      reserve_datev_export_upload: {
        Args: {
          p_export_id: string
          p_gate_token: string
          p_organization_id: string
        }
        Returns: undefined
      }
      quarantine_invoice_artifact: {
        Args: {
          p_gate_token: string
          p_invoice_id: string
          p_kind: string
          p_observed_sha256: string
        }
        Returns: undefined
      }
      reserve_invoice_artifact_upload: {
        Args: {
          p_gate_token: string
          p_invoice_id: string
          p_kind: string
          p_sha256: string
        }
        Returns: undefined
      }
      reserve_quote_pdf_upload: {
        Args: { p_gate_token: string; p_quote_id: string; p_sha256: string }
        Returns: undefined
      }
      restart_import_job: { Args: { p_job_id: string }; Returns: string }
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
      route_incoming_job_to_worker: {
        Args: { p_gate_token: string; p_job_id: string }
        Returns: undefined
      }
      save_incoming_review: {
        Args: {
          p_gate_token: string
          p_invoice: Json
          p_invoice_id: string
          p_lines: Json
        }
        Returns: Json
      }
      set_quote_decision: {
        Args: { p_decision: string; p_quote_id: string }
        Returns: undefined
      }
      update_invoice_draft: {
        Args: {
          p_head: Json
          p_invoice_id: string
          p_items: Json
          p_organization_id: string
        }
        Returns: boolean
      }
      update_quote_draft: {
        Args: {
          p_head: Json
          p_items: Json
          p_organization_id: string
          p_quote_id: string
        }
        Returns: boolean
      }
      upsert_purchase_order: {
        Args: {
          p_external_id: string
          p_header: Json
          p_lines: Json
          p_organization_id: string
          p_source: string
        }
        Returns: string
      }
    }
    Enums: {
      deletion_request_status: "pending" | "cancelled" | "executed"
      import_file_type: "pdf" | "markdown" | "xml"
      import_job_kind: "outgoing_draft" | "incoming_invoice"
      import_job_status:
        | "uploaded"
        | "parsing"
        | "extracting"
        | "extracted"
        | "failed"
        | "confirmed"
      incoming_finding_severity: "error" | "warning" | "info"
      incoming_finding_type:
        | "duplicate"
        | "missing_field"
        | "calc_mismatch"
        | "po_mismatch"
        | "validation"
        | "supplier_mismatch"
      incoming_invoice_source:
        | "xrechnung_cii"
        | "xrechnung_ubl"
        | "zugferd"
        | "pdf_llm"
      incoming_invoice_status:
        | "received"
        | "extracted"
        | "checked"
        | "needs_review"
        | "approved"
        | "exported"
        | "rejected"
      incoming_rejection_reason:
        | "duplicate"
        | "not_addressed_to_us"
        | "incorrect_content"
        | "missing_mandatory_data"
        | "not_ordered"
        | "other"
      invoice_status: "draft" | "finalized" | "cancelled"
      membership_role: "owner" | "member"
      po_match_status: "matched" | "partial" | "mismatch" | "no_po"
      purchase_order_status: "open" | "partially_invoiced" | "closed"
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
      deletion_request_status: ["pending", "cancelled", "executed"],
      import_file_type: ["pdf", "markdown", "xml"],
      import_job_kind: ["outgoing_draft", "incoming_invoice"],
      import_job_status: [
        "uploaded",
        "parsing",
        "extracting",
        "extracted",
        "failed",
        "confirmed",
      ],
      incoming_finding_severity: ["error", "warning", "info"],
      incoming_finding_type: [
        "duplicate",
        "missing_field",
        "calc_mismatch",
        "po_mismatch",
        "validation",
        "supplier_mismatch",
      ],
      incoming_invoice_source: [
        "xrechnung_cii",
        "xrechnung_ubl",
        "zugferd",
        "pdf_llm",
      ],
      incoming_invoice_status: [
        "received",
        "extracted",
        "checked",
        "needs_review",
        "approved",
        "exported",
        "rejected",
      ],
      incoming_rejection_reason: [
        "duplicate",
        "not_addressed_to_us",
        "incorrect_content",
        "missing_mandatory_data",
        "not_ordered",
        "other",
      ],
      invoice_status: ["draft", "finalized", "cancelled"],
      membership_role: ["owner", "member"],
      po_match_status: ["matched", "partial", "mismatch", "no_po"],
      purchase_order_status: ["open", "partially_invoiced", "closed"],
    },
  },
} as const

