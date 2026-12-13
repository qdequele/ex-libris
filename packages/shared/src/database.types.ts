export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never;
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      graphql: {
        Args: { extensions?: Json; operationName?: string; query?: string; variables?: Json };
        Returns: Json;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
  public: {
    Tables: {
      catalogue_suggestions: {
        Row: {
          authors: string[];
          copy_id: string;
          cover_url: string | null;
          created_at: string;
          dismissed_at: string | null;
          isbn: string | null;
          ol_edition_id: string | null;
          ol_work_id: string;
          title: string;
        };
        ComputedFields: never;
        Insert: {
          authors?: string[];
          copy_id: string;
          cover_url?: string | null;
          created_at?: string;
          dismissed_at?: string | null;
          isbn?: string | null;
          ol_edition_id?: string | null;
          ol_work_id: string;
          title: string;
        };
        Update: {
          authors?: string[];
          copy_id?: string;
          cover_url?: string | null;
          created_at?: string;
          dismissed_at?: string | null;
          isbn?: string | null;
          ol_edition_id?: string | null;
          ol_work_id?: string;
          title?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'catalogue_suggestions_copy_id_fkey';
            columns: ['copy_id'];
            isOneToOne: true;
            referencedRelation: 'copies';
            referencedColumns: ['id'];
          },
        ];
      };
      copies: {
        Row: {
          added_via: string;
          authors_snapshot: string[];
          cover_url_snapshot: string | null;
          created_at: string;
          created_by: string | null;
          custom_book_id: string | null;
          household_id: string;
          id: string;
          isbn: string | null;
          location: string | null;
          ol_edition_id: string | null;
          ol_work_id: string | null;
          status: string;
          title_snapshot: string;
          updated_at: string;
          work_key: string | null;
        };
        ComputedFields: never;
        Insert: {
          added_via?: string;
          authors_snapshot?: string[];
          cover_url_snapshot?: string | null;
          created_at?: string;
          created_by?: string | null;
          custom_book_id?: string | null;
          household_id: string;
          id?: string;
          isbn?: string | null;
          location?: string | null;
          ol_edition_id?: string | null;
          ol_work_id?: string | null;
          status?: string;
          title_snapshot: string;
          updated_at?: string;
          work_key?: never;
        };
        Update: {
          added_via?: string;
          authors_snapshot?: string[];
          cover_url_snapshot?: string | null;
          created_at?: string;
          created_by?: string | null;
          custom_book_id?: string | null;
          household_id?: string;
          id?: string;
          isbn?: string | null;
          location?: string | null;
          ol_edition_id?: string | null;
          ol_work_id?: string | null;
          status?: string;
          title_snapshot?: string;
          updated_at?: string;
          work_key?: never;
        };
        Relationships: [
          {
            foreignKeyName: 'copies_custom_book_id_fkey';
            columns: ['custom_book_id'];
            isOneToOne: false;
            referencedRelation: 'custom_books';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'copies_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      copy_events: {
        Row: {
          at: string;
          copy_id: string;
          created_by: string | null;
          from_household_id: string | null;
          from_household_name: string | null;
          from_person_name: string | null;
          id: string;
          loan_id: string | null;
          to_household_id: string | null;
          to_household_name: string | null;
          to_person_name: string | null;
          type: string;
        };
        ComputedFields: never;
        Insert: {
          at?: string;
          copy_id: string;
          created_by?: string | null;
          from_household_id?: string | null;
          from_household_name?: string | null;
          from_person_name?: string | null;
          id?: string;
          loan_id?: string | null;
          to_household_id?: string | null;
          to_household_name?: string | null;
          to_person_name?: string | null;
          type: string;
        };
        Update: {
          at?: string;
          copy_id?: string;
          created_by?: string | null;
          from_household_id?: string | null;
          from_household_name?: string | null;
          from_person_name?: string | null;
          id?: string;
          loan_id?: string | null;
          to_household_id?: string | null;
          to_household_name?: string | null;
          to_person_name?: string | null;
          type?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'copy_events_copy_id_fkey';
            columns: ['copy_id'];
            isOneToOne: false;
            referencedRelation: 'copies';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'copy_events_from_household_id_fkey';
            columns: ['from_household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'copy_events_loan_id_fkey';
            columns: ['loan_id'];
            isOneToOne: false;
            referencedRelation: 'loans';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'copy_events_to_household_id_fkey';
            columns: ['to_household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      custom_books: {
        Row: {
          authors: string[];
          cover_path: string | null;
          created_at: string;
          created_by: string | null;
          household_id: string;
          id: string;
          isbn: string | null;
          origin_household_id: string | null;
          source: string;
          spine_crop_path: string | null;
          title: string;
        };
        ComputedFields: never;
        Insert: {
          authors?: string[];
          cover_path?: string | null;
          created_at?: string;
          created_by?: string | null;
          household_id: string;
          id?: string;
          isbn?: string | null;
          origin_household_id?: string | null;
          source?: string;
          spine_crop_path?: string | null;
          title: string;
        };
        Update: {
          authors?: string[];
          cover_path?: string | null;
          created_at?: string;
          created_by?: string | null;
          household_id?: string;
          id?: string;
          isbn?: string | null;
          origin_household_id?: string | null;
          source?: string;
          spine_crop_path?: string | null;
          title?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'custom_books_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'custom_books_origin_household_id_fkey';
            columns: ['origin_household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      friendships: {
        Row: {
          created_at: string;
          status: string;
          user_a: string;
          user_b: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          status?: string;
          user_a: string;
          user_b: string;
        };
        Update: {
          created_at?: string;
          status?: string;
          user_a?: string;
          user_b?: string;
        };
        Relationships: [];
      };
      household_members: {
        Row: {
          created_at: string;
          display_name: string;
          household_id: string;
          id: string;
          is_managed: boolean;
          role: string;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          display_name: string;
          household_id: string;
          id?: string;
          is_managed?: boolean;
          role?: string;
          user_id?: string | null;
        };
        Update: {
          created_at?: string;
          display_name?: string;
          household_id?: string;
          id?: string;
          is_managed?: boolean;
          role?: string;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'household_members_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      households: {
        Row: {
          created_at: string;
          created_by: string | null;
          friends_visibility: string;
          id: string;
          name: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          friends_visibility?: string;
          id?: string;
          name: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          friends_visibility?: string;
          id?: string;
          name?: string;
        };
        Relationships: [];
      };
      invites: {
        Row: {
          accepted_at: string | null;
          accepted_by: string | null;
          code: string;
          created_at: string;
          created_by: string;
          expires_at: string;
          household_id: string | null;
          id: string;
          loan_id: string | null;
          revoked_at: string | null;
          token: string;
          type: string;
        };
        ComputedFields: never;
        Insert: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          code?: string;
          created_at?: string;
          created_by: string;
          expires_at?: string;
          household_id?: string | null;
          id?: string;
          loan_id?: string | null;
          revoked_at?: string | null;
          token?: string;
          type: string;
        };
        Update: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string;
          expires_at?: string;
          household_id?: string | null;
          id?: string;
          loan_id?: string | null;
          revoked_at?: string | null;
          token?: string;
          type?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'invites_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'invites_loan_id_fkey';
            columns: ['loan_id'];
            isOneToOne: false;
            referencedRelation: 'loans';
            referencedColumns: ['id'];
          },
        ];
      };
      loans: {
        Row: {
          authors_snapshot: string[];
          copy_id: string;
          cover_url_snapshot: string | null;
          created_at: string;
          created_by: string | null;
          due_date: string | null;
          ended_at: string | null;
          ended_by: string | null;
          from_household_id: string;
          id: string;
          invite_id: string | null;
          last_reminder_on: string | null;
          note: string | null;
          started_at: string | null;
          status: string;
          title_snapshot: string | null;
          to_household_id: string | null;
          to_name: string | null;
          to_user_id: string | null;
          type: string;
          work_key: string | null;
        };
        ComputedFields: never;
        Insert: {
          authors_snapshot?: string[];
          copy_id: string;
          cover_url_snapshot?: string | null;
          created_at?: string;
          created_by?: string | null;
          due_date?: string | null;
          ended_at?: string | null;
          ended_by?: string | null;
          from_household_id: string;
          id?: string;
          invite_id?: string | null;
          last_reminder_on?: string | null;
          note?: string | null;
          started_at?: string | null;
          status?: string;
          title_snapshot?: string | null;
          to_household_id?: string | null;
          to_name?: string | null;
          to_user_id?: string | null;
          type: string;
          work_key?: string | null;
        };
        Update: {
          authors_snapshot?: string[];
          copy_id?: string;
          cover_url_snapshot?: string | null;
          created_at?: string;
          created_by?: string | null;
          due_date?: string | null;
          ended_at?: string | null;
          ended_by?: string | null;
          from_household_id?: string;
          id?: string;
          invite_id?: string | null;
          last_reminder_on?: string | null;
          note?: string | null;
          started_at?: string | null;
          status?: string;
          title_snapshot?: string | null;
          to_household_id?: string | null;
          to_name?: string | null;
          to_user_id?: string | null;
          type?: string;
          work_key?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'loans_copy_id_fkey';
            columns: ['copy_id'];
            isOneToOne: false;
            referencedRelation: 'copies';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'loans_from_household_id_fkey';
            columns: ['from_household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'loans_invite_id_fkey';
            columns: ['invite_id'];
            isOneToOne: false;
            referencedRelation: 'invites';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'loans_to_household_id_fkey';
            columns: ['to_household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      notifications: {
        Row: {
          created_at: string;
          id: string;
          payload: NonNullable<Json>;
          push_attempts: number;
          push_claimed_until: string | null;
          push_status: string;
          pushed_at: string | null;
          read_at: string | null;
          type: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          payload?: NonNullable<Json>;
          push_attempts?: number;
          push_claimed_until?: string | null;
          push_status?: string;
          pushed_at?: string | null;
          read_at?: string | null;
          type: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          payload?: NonNullable<Json>;
          push_attempts?: number;
          push_claimed_until?: string | null;
          push_status?: string;
          pushed_at?: string | null;
          read_at?: string | null;
          type?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      profiles: {
        Row: {
          active_household_id: string | null;
          avatar_url: string | null;
          created_at: string;
          discoverable: boolean;
          display_name: string;
          id: string;
          library_visibility: string;
          onboarded_at: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active_household_id?: string | null;
          avatar_url?: string | null;
          created_at?: string;
          discoverable?: boolean;
          display_name: string;
          id: string;
          library_visibility?: string;
          onboarded_at?: string | null;
          updated_at?: string;
        };
        Update: {
          active_household_id?: string | null;
          avatar_url?: string | null;
          created_at?: string;
          discoverable?: boolean;
          display_name?: string;
          id?: string;
          library_visibility?: string;
          onboarded_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profiles_active_household_id_fkey';
            columns: ['active_household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      push_tokens: {
        Row: {
          created_at: string;
          platform: string;
          token: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          platform: string;
          token: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          platform?: string;
          token?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      reading_list_items: {
        Row: {
          added_at: string;
          added_by: string | null;
          authors_snapshot: string[];
          cover_url_snapshot: string | null;
          list_id: string;
          title_snapshot: string;
          work_key: string;
        };
        ComputedFields: never;
        Insert: {
          added_at?: string;
          added_by?: string | null;
          authors_snapshot?: string[];
          cover_url_snapshot?: string | null;
          list_id: string;
          title_snapshot: string;
          work_key: string;
        };
        Update: {
          added_at?: string;
          added_by?: string | null;
          authors_snapshot?: string[];
          cover_url_snapshot?: string | null;
          list_id?: string;
          title_snapshot?: string;
          work_key?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'reading_list_items_list_id_fkey';
            columns: ['list_id'];
            isOneToOne: false;
            referencedRelation: 'reading_lists';
            referencedColumns: ['id'];
          },
        ];
      };
      reading_lists: {
        Row: {
          created_at: string;
          created_by: string | null;
          description: string | null;
          household_id: string;
          id: string;
          kind: string;
          name: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          description?: string | null;
          household_id: string;
          id?: string;
          kind?: string;
          name: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          description?: string | null;
          household_id?: string;
          id?: string;
          kind?: string;
          name?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'reading_lists_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      reads: {
        Row: {
          created_at: string;
          finished_at: string | null;
          member_id: string;
          status: string;
          updated_at: string;
          work_key: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          finished_at?: string | null;
          member_id: string;
          status: string;
          updated_at?: string;
          work_key: string;
        };
        Update: {
          created_at?: string;
          finished_at?: string | null;
          member_id?: string;
          status?: string;
          updated_at?: string;
          work_key?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'reads_member_id_fkey';
            columns: ['member_id'];
            isOneToOne: false;
            referencedRelation: 'household_members';
            referencedColumns: ['id'];
          },
        ];
      };
      reviews: {
        Row: {
          authors_snapshot: string[];
          comment: string | null;
          cover_url_snapshot: string | null;
          created_at: string;
          member_id: string;
          rating: number | null;
          title_snapshot: string | null;
          updated_at: string;
          visibility: string;
          work_key: string;
        };
        ComputedFields: never;
        Insert: {
          authors_snapshot?: string[];
          comment?: string | null;
          cover_url_snapshot?: string | null;
          created_at?: string;
          member_id: string;
          rating?: number | null;
          title_snapshot?: string | null;
          updated_at?: string;
          visibility?: string;
          work_key: string;
        };
        Update: {
          authors_snapshot?: string[];
          comment?: string | null;
          cover_url_snapshot?: string | null;
          created_at?: string;
          member_id?: string;
          rating?: number | null;
          title_snapshot?: string | null;
          updated_at?: string;
          visibility?: string;
          work_key?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'reviews_member_id_fkey';
            columns: ['member_id'];
            isOneToOne: false;
            referencedRelation: 'household_members';
            referencedColumns: ['id'];
          },
        ];
      };
      scan_items: {
        Row: {
          bbox: Json | null;
          candidates: NonNullable<Json>;
          confidence: number | null;
          copy_id: string | null;
          created_at: string;
          duplicate_of_item_id: string | null;
          existing_copy_id: string | null;
          id: string;
          match_status: string | null;
          notes: string | null;
          photo_id: string | null;
          proposed_work_id: string | null;
          raw_author: string | null;
          raw_title: string | null;
          resolution: string | null;
          resolved_at: string | null;
          run_id: string | null;
          session_id: string;
          source: string;
          spine_crop_path: string | null;
          unreadable: boolean;
        };
        ComputedFields: never;
        Insert: {
          bbox?: Json | null;
          candidates?: NonNullable<Json>;
          confidence?: number | null;
          copy_id?: string | null;
          created_at?: string;
          duplicate_of_item_id?: string | null;
          existing_copy_id?: string | null;
          id?: string;
          match_status?: string | null;
          notes?: string | null;
          photo_id?: string | null;
          proposed_work_id?: string | null;
          raw_author?: string | null;
          raw_title?: string | null;
          resolution?: string | null;
          resolved_at?: string | null;
          run_id?: string | null;
          session_id: string;
          source?: string;
          spine_crop_path?: string | null;
          unreadable?: boolean;
        };
        Update: {
          bbox?: Json | null;
          candidates?: NonNullable<Json>;
          confidence?: number | null;
          copy_id?: string | null;
          created_at?: string;
          duplicate_of_item_id?: string | null;
          existing_copy_id?: string | null;
          id?: string;
          match_status?: string | null;
          notes?: string | null;
          photo_id?: string | null;
          proposed_work_id?: string | null;
          raw_author?: string | null;
          raw_title?: string | null;
          resolution?: string | null;
          resolved_at?: string | null;
          run_id?: string | null;
          session_id?: string;
          source?: string;
          spine_crop_path?: string | null;
          unreadable?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'scan_items_copy_id_fkey';
            columns: ['copy_id'];
            isOneToOne: false;
            referencedRelation: 'copies';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'scan_items_duplicate_of_item_id_fkey';
            columns: ['duplicate_of_item_id'];
            isOneToOne: false;
            referencedRelation: 'scan_items';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'scan_items_existing_copy_id_fkey';
            columns: ['existing_copy_id'];
            isOneToOne: false;
            referencedRelation: 'copies';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'scan_items_photo_id_fkey';
            columns: ['photo_id'];
            isOneToOne: false;
            referencedRelation: 'scan_photos';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'scan_items_run_id_fkey';
            columns: ['run_id'];
            isOneToOne: false;
            referencedRelation: 'scan_photo_runs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'scan_items_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'scan_sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      scan_photo_runs: {
        Row: {
          error: string | null;
          fallback_used: boolean;
          finished_at: string | null;
          id: string;
          input_tokens: number;
          items_count: number | null;
          latency_ms: number | null;
          model: string | null;
          models_tried: string[];
          output_tokens: number;
          photo_id: string;
          provider: string | null;
          session_id: string;
          started_at: string;
          status: string;
          tiles_count: number;
          vision_calls: number;
          vision_latency_ms: number;
        };
        ComputedFields: never;
        Insert: {
          error?: string | null;
          fallback_used?: boolean;
          finished_at?: string | null;
          id?: string;
          input_tokens?: number;
          items_count?: number | null;
          latency_ms?: number | null;
          model?: string | null;
          models_tried?: string[];
          output_tokens?: number;
          photo_id: string;
          provider?: string | null;
          session_id: string;
          started_at?: string;
          status?: string;
          tiles_count?: number;
          vision_calls?: number;
          vision_latency_ms?: number;
        };
        Update: {
          error?: string | null;
          fallback_used?: boolean;
          finished_at?: string | null;
          id?: string;
          input_tokens?: number;
          items_count?: number | null;
          latency_ms?: number | null;
          model?: string | null;
          models_tried?: string[];
          output_tokens?: number;
          photo_id?: string;
          provider?: string | null;
          session_id?: string;
          started_at?: string;
          status?: string;
          tiles_count?: number;
          vision_calls?: number;
          vision_latency_ms?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'scan_photo_runs_photo_id_fkey';
            columns: ['photo_id'];
            isOneToOne: false;
            referencedRelation: 'scan_photos';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'scan_photo_runs_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'scan_sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      scan_photos: {
        Row: {
          attempts: number;
          created_at: string;
          current_run_id: string | null;
          error: string | null;
          height: number | null;
          id: string;
          ocr_lines: Json | null;
          processed_at: string | null;
          processing_started_at: string | null;
          session_id: string;
          status: string;
          storage_path: string;
          tiles: NonNullable<Json>;
          width: number | null;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          created_at?: string;
          current_run_id?: string | null;
          error?: string | null;
          height?: number | null;
          id?: string;
          ocr_lines?: Json | null;
          processed_at?: string | null;
          processing_started_at?: string | null;
          session_id: string;
          status?: string;
          storage_path: string;
          tiles?: NonNullable<Json>;
          width?: number | null;
        };
        Update: {
          attempts?: number;
          created_at?: string;
          current_run_id?: string | null;
          error?: string | null;
          height?: number | null;
          id?: string;
          ocr_lines?: Json | null;
          processed_at?: string | null;
          processing_started_at?: string | null;
          session_id?: string;
          status?: string;
          storage_path?: string;
          tiles?: NonNullable<Json>;
          width?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'scan_photos_current_run_id_fkey';
            columns: ['current_run_id'];
            isOneToOne: false;
            referencedRelation: 'scan_photo_runs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'scan_photos_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'scan_sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      scan_sessions: {
        Row: {
          completed_at: string | null;
          created_at: string;
          created_by: string | null;
          household_id: string;
          id: string;
          location: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          completed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          household_id: string;
          id?: string;
          location?: string | null;
          status?: string;
        };
        Update: {
          completed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          household_id?: string;
          id?: string;
          location?: string | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'scan_sessions_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      accept_catalogue_suggestion: { Args: { p_copy_id: string }; Returns: number };
      accept_invite: { Args: { p_household_id?: string; p_token_or_code: string }; Returns: Json };
      add_copy: {
        Args: {
          p_added_via?: string;
          p_authors?: string[];
          p_cover_url?: string;
          p_custom_book_id?: string;
          p_custom_source?: string;
          p_household_id?: string;
          p_isbn?: string;
          p_location?: string;
          p_ol_edition_id?: string;
          p_ol_work_id?: string;
          p_title?: string;
        };
        Returns: {
          added_via: string;
          authors_snapshot: string[];
          cover_url_snapshot: string | null;
          created_at: string;
          created_by: string | null;
          custom_book_id: string | null;
          household_id: string;
          id: string;
          isbn: string | null;
          location: string | null;
          ol_edition_id: string | null;
          ol_work_id: string | null;
          status: string;
          title_snapshot: string;
          updated_at: string;
          work_key: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'copies';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      add_reading_list_items: { Args: { p_items: Json; p_list_id: string }; Returns: number };
      borrowed_copy: { Args: { p_copy_id: string }; Returns: Json };
      cancel_friend_request: { Args: { p_user_id: string }; Returns: boolean };
      cancel_loan: { Args: { p_loan_id: string }; Returns: Json };
      cancel_loan_request: { Args: { p_loan_id: string }; Returns: Json };
      catalogue_link_copy: {
        Args: {
          p_authors: string[];
          p_copy_id: string;
          p_cover_url: string;
          p_isbn: string;
          p_ol_edition_id: string;
          p_ol_work_id: string;
          p_title: string;
        };
        Returns: number;
      };
      catalogue_refresh_claim: {
        Args: { p_days?: number; p_limit?: number };
        Returns: {
          authors: string[];
          copy_id: string;
          custom: boolean;
          isbn: string;
          ol_work_id: string;
          title: string;
        }[];
      };
      catalogue_set_cover: { Args: { p_copy_id: string; p_cover_url: string }; Returns: boolean };
      catalogue_suggest: {
        Args: {
          p_authors: string[];
          p_copy_id: string;
          p_cover_url: string;
          p_isbn: string;
          p_ol_edition_id: string;
          p_ol_work_id: string;
          p_title: string;
        };
        Returns: boolean;
      };
      commit_scan_session: {
        Args: { p_decisions?: Json; p_location?: string; p_session_id: string };
        Returns: Json;
      };
      copy_borrowers: {
        Args: { p_copy_ids: string[] };
        Returns: {
          borrower_name: string;
          copy_id: string;
          due_date: string;
          loan_id: string;
          since: string;
        }[];
      };
      copy_provenance: { Args: { p_copy_id: string }; Returns: Json };
      create_friend_invite: { Args: Record<PropertyKey, never>; Returns: Json };
      create_household: {
        Args: { p_name: string };
        Returns: {
          created_at: string;
          created_by: string | null;
          friends_visibility: string;
          id: string;
          name: string;
        };
        SetofOptions: {
          from: '*';
          to: 'households';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_household_invite: { Args: { p_household_id?: string }; Returns: Json };
      create_managed_profile: {
        Args: { p_display_name: string; p_household_id?: string };
        Returns: {
          created_at: string;
          display_name: string;
          household_id: string;
          id: string;
          is_managed: boolean;
          role: string;
          user_id: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'household_members';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      delete_household: { Args: { p_household_id: string }; Returns: Json };
      delete_managed_profile: { Args: { p_member_id: string }; Returns: undefined };
      delete_review: { Args: { p_member_id: string; p_work_key: string }; Returns: boolean };
      dismiss_catalogue_suggestion: { Args: { p_copy_id: string }; Returns: undefined };
      ensure_wishlist: { Args: { p_household_id: string }; Returns: string };
      friend_libraries: { Args: { p_user_id: string }; Returns: Json };
      friend_library_copies: {
        Args: { p_household_id: string; p_limit?: number; p_offset?: number; p_query?: string };
        Returns: Json;
      };
      friend_profile: { Args: { p_user_id: string }; Returns: Json };
      friend_wishlist: { Args: { p_household_id: string }; Returns: Json };
      friends_with_work: { Args: { p_work_key: string }; Returns: Json };
      get_my_context: { Args: Record<PropertyKey, never>; Returns: Json };
      leave_household: { Args: { p_household_id: string }; Returns: Json };
      lend_copy: {
        Args: {
          p_copy_id: string;
          p_due_date?: string;
          p_note?: string;
          p_to_name?: string;
          p_to_user_id?: string;
          p_type?: string;
        };
        Returns: Json;
      };
      library_documents: { Args: { p_copy_ids: string[] }; Returns: Json[] };
      library_reading_stats: { Args: { p_household_id?: string }; Returns: Json };
      mark_notifications_read: { Args: { p_ids?: string[] }; Returns: number };
      move_copy: {
        Args: { p_copy_id: string; p_household_id: string };
        Returns: {
          added_via: string;
          authors_snapshot: string[];
          cover_url_snapshot: string | null;
          created_at: string;
          created_by: string | null;
          custom_book_id: string | null;
          household_id: string;
          id: string;
          isbn: string | null;
          location: string | null;
          ol_edition_id: string | null;
          ol_work_id: string | null;
          status: string;
          title_snapshot: string;
          updated_at: string;
          work_key: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'copies';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      my_friend_requests: { Args: Record<PropertyKey, never>; Returns: Json };
      my_friends: { Args: Record<PropertyKey, never>; Returns: Json };
      my_household_ids: { Args: Record<PropertyKey, never>; Returns: string[] };
      my_invites: { Args: Record<PropertyKey, never>; Returns: Json };
      my_loans: { Args: Record<PropertyKey, never>; Returns: Json };
      notify_ack: {
        Args: {
          p_failed?: string[];
          p_invalid_tokens?: string[];
          p_release?: string[];
          p_retry?: string[];
          p_sent?: string[];
        };
        Returns: undefined;
      };
      notify_claim: {
        Args: { p_limit?: number };
        Returns: {
          attempts: number;
          created_at: string;
          id: string;
          payload: Json;
          tokens: string[];
          type: string;
          user_id: string;
        }[];
      };
      preview_invite: { Args: { p_token_or_code: string }; Returns: Json };
      register_push_token: { Args: { p_platform?: string; p_token: string }; Returns: undefined };
      remove_friend: { Args: { p_user_id: string }; Returns: boolean };
      remove_household_member: { Args: { p_member_id: string }; Returns: Json };
      rename_household_member: {
        Args: { p_display_name: string; p_member_id: string };
        Returns: {
          created_at: string;
          display_name: string;
          household_id: string;
          id: string;
          is_managed: boolean;
          role: string;
          user_id: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'household_members';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      request_loan: {
        Args: {
          p_copy_id?: string;
          p_household_id?: string;
          p_note?: string;
          p_to_household_id?: string;
          p_work_key?: string;
        };
        Returns: Json;
      };
      respond_to_friend_request: { Args: { p_accept: boolean; p_user_id: string }; Returns: Json };
      respond_to_loan: {
        Args: { p_accept: boolean; p_household_id?: string; p_loan_id: string };
        Returns: Json;
      };
      respond_to_loan_request: {
        Args: { p_accept: boolean; p_due_date?: string; p_loan_id: string };
        Returns: Json;
      };
      return_loan: { Args: { p_loan_id: string }; Returns: Json };
      revoke_invite: { Args: { p_invite_id: string }; Returns: Json };
      scan_photo_claim: {
        Args: { p_force?: boolean; p_photo_id: string; p_stale_seconds?: number };
        Returns: Json;
      };
      scan_photo_complete: {
        Args: { p_items: Json; p_photo_id: string; p_run?: Json; p_run_id: string };
        Returns: Json;
      };
      scan_photo_fail: {
        Args: { p_error: string; p_photo_id: string; p_run?: Json; p_run_id: string };
        Returns: Json;
      };
      search_people: { Args: { p_query: string }; Returns: Json };
      send_friend_request: { Args: { p_user_id: string }; Returns: Json };
      set_active_household: {
        Args: { p_household_id: string };
        Returns: {
          active_household_id: string | null;
          avatar_url: string | null;
          created_at: string;
          discoverable: boolean;
          display_name: string;
          id: string;
          library_visibility: string;
          onboarded_at: string | null;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'profiles';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      set_household_friends_visibility: {
        Args: { p_household_id: string; p_visibility: string };
        Returns: Json;
      };
      set_read_status: {
        Args: {
          p_finished_at?: string;
          p_member_id: string;
          p_status?: string;
          p_work_key: string;
        };
        Returns: {
          created_at: string;
          finished_at: string | null;
          member_id: string;
          status: string;
          updated_at: string;
          work_key: string;
        };
        SetofOptions: {
          from: '*';
          to: 'reads';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      set_read_status_many: {
        Args: { p_member_id: string; p_status?: string; p_work_keys: string[] };
        Returns: number;
      };
      sync_library_ack: { Args: { p_claim_id: string }; Returns: number };
      sync_library_claim: {
        Args: { p_lease_seconds?: number; p_limit?: number };
        Returns: {
          claim_id: string;
          copy_ids: string[];
        }[];
      };
      sync_library_dead_letter: { Args: { p_claim_id: string; p_entries: Json }; Returns: number };
      sync_library_documents: {
        Args: { p_copy_ids: string[] };
        Returns: {
          copy_id: string;
          document: Json;
          error: string;
        }[];
      };
      sync_library_pending: { Args: { p_household_ids?: string[] }; Returns: number };
      transfer_household_ownership: {
        Args: { p_household_id: string; p_member_id: string };
        Returns: Json;
      };
      unregister_push_token: { Args: { p_token: string }; Returns: boolean };
      update_my_profile: {
        Args: {
          p_avatar_url?: string;
          p_discoverable?: boolean;
          p_display_name?: string;
          p_library_visibility?: string;
          p_onboarded?: boolean;
        };
        Returns: {
          active_household_id: string | null;
          avatar_url: string | null;
          created_at: string;
          discoverable: boolean;
          display_name: string;
          id: string;
          library_visibility: string;
          onboarded_at: string | null;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'profiles';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      upsert_review: {
        Args: {
          p_authors?: string[];
          p_comment?: string;
          p_cover_url?: string;
          p_member_id: string;
          p_private?: boolean;
          p_rating?: number;
          p_title?: string;
          p_work_key: string;
        };
        Returns: Json;
      };
      work_reviews: { Args: { p_work_key: string }; Returns: Json };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema['Enums'] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema['CompositeTypes'] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const;
