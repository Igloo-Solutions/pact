-- Legacy schema migration 20260907_141722_initial. Applied history is recorded in public.payload_migrations.
-- Preserved verbatim from the previous migration source; never edit an applied migration.
CREATE TYPE "public"."enum_users_section_scopes" AS ENUM('overview', 'branding', 'product-workflows', 'documentation', 'roadmap', 'agent-rules');
CREATE TYPE "public"."enum_users_role" AS ENUM('admin', 'editor', 'contributor', 'reader');
CREATE TYPE "public"."enum_api_keys_scopes" AS ENUM('wiki:read', 'wiki:write', 'wiki:publish', 'wiki:reconcile', 'wiki:rules', 'keys:manage');
CREATE TYPE "public"."enum_api_keys_section_scopes" AS ENUM('overview', 'branding', 'product-workflows', 'documentation', 'roadmap', 'agent-rules');
CREATE TYPE "public"."enum_mcp_usage_events_outcome" AS ENUM('success', 'error');
CREATE TYPE "public"."enum_branding_pages_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_branding_pages_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__branding_pages_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__branding_pages_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_workflows_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_workflows_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__workflows_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__workflows_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_wiki_pages_section" AS ENUM('canon', 'product', 'sources', 'records');
CREATE TYPE "public"."enum_wiki_pages_page_status" AS ENUM('living', 'record', 'canon');
CREATE TYPE "public"."enum_wiki_pages_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_wiki_pages_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__wiki_pages_v_version_section" AS ENUM('canon', 'product', 'sources', 'records');
CREATE TYPE "public"."enum__wiki_pages_v_version_page_status" AS ENUM('living', 'record', 'canon');
CREATE TYPE "public"."enum__wiki_pages_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__wiki_pages_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_amendments_kind" AS ENUM('token', 'component', 'rule', 'spec');
CREATE TYPE "public"."enum_amendments_state" AS ENUM('open', 'declined', 'deferred');
CREATE TYPE "public"."enum_amendments_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_amendments_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__amendments_v_version_kind" AS ENUM('token', 'component', 'rule', 'spec');
CREATE TYPE "public"."enum__amendments_v_version_state" AS ENUM('open', 'declined', 'deferred');
CREATE TYPE "public"."enum__amendments_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__amendments_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_sources_type" AS ENUM('document', 'pdf', 'transcript', 'conversation', 'notes', 'spec', 'fsd', 'poc', 'code', 'progress', 'walkthrough', 'other');
CREATE TYPE "public"."enum_sources_authority" AS ENUM('source', 'canon', 'historical');
CREATE TYPE "public"."enum_sources_origin_kind" AS ENUM('external', 'repo', 'mcp');
CREATE TYPE "public"."enum_sources_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_sources_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__sources_v_version_type" AS ENUM('document', 'pdf', 'transcript', 'conversation', 'notes', 'spec', 'fsd', 'poc', 'code', 'progress', 'walkthrough', 'other');
CREATE TYPE "public"."enum__sources_v_version_authority" AS ENUM('source', 'canon', 'historical');
CREATE TYPE "public"."enum__sources_v_version_origin_kind" AS ENUM('external', 'repo', 'mcp');
CREATE TYPE "public"."enum__sources_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__sources_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_knowledge_items_item_status" AS ENUM('blocking', 'open', 'partial', 'closed');
CREATE TYPE "public"."enum_knowledge_items_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_knowledge_items_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__knowledge_items_v_version_item_status" AS ENUM('blocking', 'open', 'partial', 'closed');
CREATE TYPE "public"."enum__knowledge_items_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__knowledge_items_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_records_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_records_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__records_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__records_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_milestones_build_status" AS ENUM('complete', 'in-progress', 'planned', 'blocked');
CREATE TYPE "public"."enum_milestones_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_milestones_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__milestones_v_version_build_status" AS ENUM('complete', 'in-progress', 'planned', 'blocked');
CREATE TYPE "public"."enum__milestones_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__milestones_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_status_updates_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_status_updates_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__status_updates_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__status_updates_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_agent_rules_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_agent_rules_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__agent_rules_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__agent_rules_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_discussion_items_kind" AS ENUM('reconcile', 'blocker', 'conversation');
CREATE TYPE "public"."enum_discussion_items_discussion_status" AS ENUM('open', 'needs-discussion', 'blocked', 'resolved', 'deferred');
CREATE TYPE "public"."enum_discussion_items_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum_discussion_items_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum__discussion_items_v_version_kind" AS ENUM('reconcile', 'blocker', 'conversation');
CREATE TYPE "public"."enum__discussion_items_v_version_discussion_status" AS ENUM('open', 'needs-discussion', 'blocked', 'resolved', 'deferred');
CREATE TYPE "public"."enum__discussion_items_v_version_content_status" AS ENUM('current', 'partial', 'planned', 'conflicted', 'archived', 'awaiting-kit', 'inferred');
CREATE TYPE "public"."enum__discussion_items_v_version_status" AS ENUM('draft', 'published');
CREATE TYPE "public"."enum_relations_from_collection" AS ENUM('branding-pages', 'workflows', 'sources', 'records', 'knowledge-items', 'milestones', 'status-updates', 'agent-rules', 'discussion-items', 'wiki-pages', 'amendments');
CREATE TYPE "public"."enum_relations_to_collection" AS ENUM('branding-pages', 'workflows', 'sources', 'records', 'knowledge-items', 'milestones', 'status-updates', 'agent-rules', 'discussion-items', 'wiki-pages', 'amendments');
CREATE TYPE "public"."enum_relations_kind" AS ENUM('related', 'impacts', 'supersedes', 'conflictsWith', 'implements');
CREATE TYPE "public"."enum_change_proposals_state" AS ENUM('draft', 'approved', 'rejected');
CREATE TABLE "users_section_scopes" (
	"order" integer NOT NULL,
	"parent_id" integer NOT NULL,
	"value" "enum_users_section_scopes",
	"id" serial PRIMARY KEY NOT NULL
);

CREATE TABLE "users_sessions" (
	"_order" integer NOT NULL,
	"_parent_id" integer NOT NULL,
	"id" varchar PRIMARY KEY NOT NULL,
	"created_at" timestamp(3) with time zone,
	"expires_at" timestamp(3) with time zone NOT NULL
);

CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"role" "enum_users_role" DEFAULT 'reader' NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"email" varchar NOT NULL,
	"reset_password_token" varchar,
	"reset_password_expiration" timestamp(3) with time zone,
	"salt" varchar,
	"hash" varchar,
	"login_attempts" numeric DEFAULT 0,
	"lock_until" timestamp(3) with time zone
);

CREATE TABLE "api_keys_scopes" (
	"order" integer NOT NULL,
	"parent_id" integer NOT NULL,
	"value" "enum_api_keys_scopes",
	"id" serial PRIMARY KEY NOT NULL
);

CREATE TABLE "api_keys_section_scopes" (
	"order" integer NOT NULL,
	"parent_id" integer NOT NULL,
	"value" "enum_api_keys_section_scopes",
	"id" serial PRIMARY KEY NOT NULL
);

CREATE TABLE "api_keys" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar NOT NULL,
	"key_id" varchar NOT NULL,
	"secret_hash" varchar NOT NULL,
	"expires_at" timestamp(3) with time zone,
	"revoked_at" timestamp(3) with time zone,
	"last_used_at" timestamp(3) with time zone,
	"created_by_id" integer,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "mcp_usage_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"key_id" varchar NOT NULL,
	"tool_name" varchar,
	"rpc_method" varchar NOT NULL,
	"outcome" "enum_mcp_usage_events_outcome" NOT NULL,
	"status_code" numeric NOT NULL,
	"duration_ms" numeric NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "sections" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar NOT NULL,
	"slug" varchar NOT NULL,
	"nav_order" numeric DEFAULT 0,
	"description" varchar,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "branding_pages" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"purpose" varchar,
	"body" jsonb,
	"content_status" "enum_branding_pages_content_status" DEFAULT 'current',
	"assets_note" varchar,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_branding_pages_status" DEFAULT 'draft'
);

CREATE TABLE "_branding_pages_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_purpose" varchar,
	"version_body" jsonb,
	"version_content_status" "enum__branding_pages_v_version_content_status" DEFAULT 'current',
	"version_assets_note" varchar,
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__branding_pages_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "workflows" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"kind" varchar,
	"purpose" varchar,
	"body" jsonb,
	"content_status" "enum_workflows_content_status" DEFAULT 'current',
	"artifact_html" varchar,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_workflows_status" DEFAULT 'draft'
);

CREATE TABLE "_workflows_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_kind" varchar,
	"version_purpose" varchar,
	"version_body" jsonb,
	"version_content_status" "enum__workflows_v_version_content_status" DEFAULT 'current',
	"version_artifact_html" varchar,
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__workflows_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "wiki_pages" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"original_path" varchar,
	"section" "enum_wiki_pages_section",
	"page_status" "enum_wiki_pages_page_status",
	"description" varchar,
	"updated_on" timestamp(3) with time zone,
	"source_commit" varchar,
	"body_markdown" varchar,
	"content_hash" varchar,
	"workflow_id" integer,
	"content_status" "enum_wiki_pages_content_status" DEFAULT 'current',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_wiki_pages_status" DEFAULT 'draft'
);

CREATE TABLE "_wiki_pages_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_original_path" varchar,
	"version_section" "enum__wiki_pages_v_version_section",
	"version_page_status" "enum__wiki_pages_v_version_page_status",
	"version_description" varchar,
	"version_updated_on" timestamp(3) with time zone,
	"version_source_commit" varchar,
	"version_body_markdown" varchar,
	"version_content_hash" varchar,
	"version_workflow_id" integer,
	"version_content_status" "enum__wiki_pages_v_version_content_status" DEFAULT 'current',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__wiki_pages_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "amendments" (
	"id" serial PRIMARY KEY NOT NULL,
	"external_id" varchar,
	"slug" varchar,
	"title" varchar,
	"detail" varchar,
	"kind" "enum_amendments_kind",
	"section_reference" varchar,
	"found" varchar,
	"verified" varchar,
	"state" "enum_amendments_state" DEFAULT 'open',
	"outcome" varchar,
	"clarifies" boolean DEFAULT false,
	"source_commit" varchar,
	"content_status" "enum_amendments_content_status" DEFAULT 'current',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_amendments_status" DEFAULT 'draft'
);

CREATE TABLE "_amendments_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_external_id" varchar,
	"version_slug" varchar,
	"version_title" varchar,
	"version_detail" varchar,
	"version_kind" "enum__amendments_v_version_kind",
	"version_section_reference" varchar,
	"version_found" varchar,
	"version_verified" varchar,
	"version_state" "enum__amendments_v_version_state" DEFAULT 'open',
	"version_outcome" varchar,
	"version_clarifies" boolean DEFAULT false,
	"version_source_commit" varchar,
	"version_content_status" "enum__amendments_v_version_content_status" DEFAULT 'current',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__amendments_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "sources" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"type" "enum_sources_type",
	"origin_path" varchar,
	"url" varchar,
	"body_markdown" varchar,
	"ingested_at" timestamp(3) with time zone,
	"authority" "enum_sources_authority" DEFAULT 'source',
	"content_hash" varchar,
	"promoted_content_hash" varchar,
	"canon_id" varchar,
	"read_only" boolean DEFAULT false,
	"origin_kind" "enum_sources_origin_kind",
	"source_of_record" varchar,
	"promoted_at" timestamp(3) with time zone,
	"conversion_method" varchar,
	"corrected_against" varchar,
	"content_status" "enum_sources_content_status" DEFAULT 'current',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_sources_status" DEFAULT 'draft'
);

CREATE TABLE "_sources_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_type" "enum__sources_v_version_type",
	"version_origin_path" varchar,
	"version_url" varchar,
	"version_body_markdown" varchar,
	"version_ingested_at" timestamp(3) with time zone,
	"version_authority" "enum__sources_v_version_authority" DEFAULT 'source',
	"version_content_hash" varchar,
	"version_promoted_content_hash" varchar,
	"version_canon_id" varchar,
	"version_read_only" boolean DEFAULT false,
	"version_origin_kind" "enum__sources_v_version_origin_kind",
	"version_source_of_record" varchar,
	"version_promoted_at" timestamp(3) with time zone,
	"version_conversion_method" varchar,
	"version_corrected_against" varchar,
	"version_content_status" "enum__sources_v_version_content_status" DEFAULT 'current',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__sources_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "knowledge_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"external_id" varchar,
	"slug" varchar,
	"title" varchar,
	"detail" varchar,
	"why" varchar,
	"owner" varchar,
	"item_status" "enum_knowledge_items_item_status",
	"blocks" varchar,
	"source" jsonb,
	"resolution" varchar,
	"reviewed_against" jsonb,
	"assertion" jsonb,
	"content_status" "enum_knowledge_items_content_status" DEFAULT 'current',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_knowledge_items_status" DEFAULT 'draft'
);

CREATE TABLE "knowledge_items_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"sources_id" integer
);

CREATE TABLE "_knowledge_items_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_external_id" varchar,
	"version_slug" varchar,
	"version_title" varchar,
	"version_detail" varchar,
	"version_why" varchar,
	"version_owner" varchar,
	"version_item_status" "enum__knowledge_items_v_version_item_status",
	"version_blocks" varchar,
	"version_source" jsonb,
	"version_resolution" varchar,
	"version_reviewed_against" jsonb,
	"version_assertion" jsonb,
	"version_content_status" "enum__knowledge_items_v_version_content_status" DEFAULT 'current',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__knowledge_items_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "_knowledge_items_v_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"sources_id" integer
);

CREATE TABLE "records" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"purpose" varchar,
	"body" jsonb,
	"original_path" varchar,
	"source_commit" varchar,
	"body_markdown" varchar,
	"content_hash" varchar,
	"content_status" "enum_records_content_status" DEFAULT 'current',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_records_status" DEFAULT 'draft'
);

CREATE TABLE "records_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"sources_id" integer,
	"workflows_id" integer
);

CREATE TABLE "_records_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_purpose" varchar,
	"version_body" jsonb,
	"version_original_path" varchar,
	"version_source_commit" varchar,
	"version_body_markdown" varchar,
	"version_content_hash" varchar,
	"version_content_status" "enum__records_v_version_content_status" DEFAULT 'current',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__records_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "_records_v_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"sources_id" integer,
	"workflows_id" integer
);

CREATE TABLE "milestones" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"phase" varchar,
	"gate" varchar,
	"gate_signed_off" boolean DEFAULT false,
	"timeline_order" numeric DEFAULT 0,
	"build_status" "enum_milestones_build_status" DEFAULT 'planned',
	"started_on" timestamp(3) with time zone,
	"target_on" timestamp(3) with time zone,
	"completed_on" timestamp(3) with time zone,
	"build_progress" varchar,
	"body" jsonb,
	"content_status" "enum_milestones_content_status" DEFAULT 'current',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_milestones_status" DEFAULT 'draft'
);

CREATE TABLE "_milestones_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_phase" varchar,
	"version_gate" varchar,
	"version_gate_signed_off" boolean DEFAULT false,
	"version_timeline_order" numeric DEFAULT 0,
	"version_build_status" "enum__milestones_v_version_build_status" DEFAULT 'planned',
	"version_started_on" timestamp(3) with time zone,
	"version_target_on" timestamp(3) with time zone,
	"version_completed_on" timestamp(3) with time zone,
	"version_build_progress" varchar,
	"version_body" jsonb,
	"version_content_status" "enum__milestones_v_version_content_status" DEFAULT 'current',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__milestones_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "status_updates" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"summary" varchar,
	"body" jsonb,
	"content_status" "enum_status_updates_content_status" DEFAULT 'current',
	"inferred" boolean DEFAULT false,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_status_updates_status" DEFAULT 'draft'
);

CREATE TABLE "_status_updates_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_summary" varchar,
	"version_body" jsonb,
	"version_content_status" "enum__status_updates_v_version_content_status" DEFAULT 'current',
	"version_inferred" boolean DEFAULT false,
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__status_updates_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "agent_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"priority" numeric DEFAULT 100,
	"body" jsonb,
	"content_status" "enum_agent_rules_content_status" DEFAULT 'current',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_agent_rules_status" DEFAULT 'draft'
);

CREATE TABLE "_agent_rules_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_priority" numeric DEFAULT 100,
	"version_body" jsonb,
	"version_content_status" "enum__agent_rules_v_version_content_status" DEFAULT 'current',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__agent_rules_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "discussion_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar,
	"slug" varchar,
	"kind" "enum_discussion_items_kind" DEFAULT 'conversation',
	"discussion_status" "enum_discussion_items_discussion_status" DEFAULT 'open',
	"summary" varchar,
	"discussion_prompt" varchar,
	"context" varchar,
	"owner" varchar,
	"participants" varchar,
	"external_url" varchar,
	"external_label" varchar,
	"outcome" varchar,
	"content_status" "enum_discussion_items_content_status" DEFAULT 'current',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_discussion_items_status" DEFAULT 'draft'
);

CREATE TABLE "_discussion_items_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_title" varchar,
	"version_slug" varchar,
	"version_kind" "enum__discussion_items_v_version_kind" DEFAULT 'conversation',
	"version_discussion_status" "enum__discussion_items_v_version_discussion_status" DEFAULT 'open',
	"version_summary" varchar,
	"version_discussion_prompt" varchar,
	"version_context" varchar,
	"version_owner" varchar,
	"version_participants" varchar,
	"version_external_url" varchar,
	"version_external_label" varchar,
	"version_outcome" varchar,
	"version_content_status" "enum__discussion_items_v_version_content_status" DEFAULT 'current',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__discussion_items_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"latest" boolean
);

CREATE TABLE "relations" (
	"id" serial PRIMARY KEY NOT NULL,
	"label" varchar,
	"from_collection" "enum_relations_from_collection" NOT NULL,
	"from_slug" varchar NOT NULL,
	"to_collection" "enum_relations_to_collection" NOT NULL,
	"to_slug" varchar NOT NULL,
	"kind" "enum_relations_kind" NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "change_proposals" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar NOT NULL,
	"target_collection" varchar NOT NULL,
	"target_slug" varchar NOT NULL,
	"patch_summary" varchar,
	"impact_report" jsonb,
	"conflict_report" jsonb,
	"state" "enum_change_proposals_state" DEFAULT 'draft',
	"proposed_by_id" integer,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "payload_kv" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" varchar NOT NULL,
	"data" jsonb NOT NULL
);

CREATE TABLE "payload_locked_documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"global_slug" varchar,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "payload_locked_documents_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"users_id" integer,
	"api_keys_id" integer,
	"mcp_usage_events_id" integer,
	"sections_id" integer,
	"branding_pages_id" integer,
	"workflows_id" integer,
	"wiki_pages_id" integer,
	"amendments_id" integer,
	"sources_id" integer,
	"knowledge_items_id" integer,
	"records_id" integer,
	"milestones_id" integer,
	"status_updates_id" integer,
	"agent_rules_id" integer,
	"discussion_items_id" integer,
	"relations_id" integer,
	"change_proposals_id" integer
);

CREATE TABLE "payload_preferences" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" varchar,
	"value" jsonb,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "payload_preferences_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"users_id" integer
);

CREATE TABLE "payload_migrations" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar,
	"batch" numeric,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "overview_repositories" (
	"_order" integer NOT NULL,
	"_parent_id" integer NOT NULL,
	"id" varchar PRIMARY KEY NOT NULL,
	"name" varchar NOT NULL,
	"scope" varchar NOT NULL,
	"url" varchar
);

CREATE TABLE "overview" (
	"id" serial PRIMARY KEY NOT NULL,
	"eyebrow" varchar DEFAULT 'Company knowledge',
	"headline" varchar NOT NULL,
	"lede" varchar,
	"updated_at" timestamp(3) with time zone,
	"created_at" timestamp(3) with time zone
);

CREATE TABLE "site_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"site_name" varchar DEFAULT 'Living PRD' NOT NULL,
	"short_name" varchar DEFAULT 'PRD' NOT NULL,
	"subtitle" varchar DEFAULT 'Knowledge Wiki',
	"description" varchar DEFAULT 'A presentation layer for a living PRD stored in the database.',
	"updated_at" timestamp(3) with time zone,
	"created_at" timestamp(3) with time zone
);

ALTER TABLE "users_section_scopes" ADD CONSTRAINT "users_section_scopes_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "users_sessions" ADD CONSTRAINT "users_sessions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "api_keys_scopes" ADD CONSTRAINT "api_keys_scopes_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "api_keys_section_scopes" ADD CONSTRAINT "api_keys_section_scopes_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_branding_pages_v" ADD CONSTRAINT "_branding_pages_v_parent_id_branding_pages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."branding_pages"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_workflows_v" ADD CONSTRAINT "_workflows_v_parent_id_workflows_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."workflows"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "wiki_pages" ADD CONSTRAINT "wiki_pages_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_wiki_pages_v" ADD CONSTRAINT "_wiki_pages_v_parent_id_wiki_pages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."wiki_pages"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_wiki_pages_v" ADD CONSTRAINT "_wiki_pages_v_version_workflow_id_workflows_id_fk" FOREIGN KEY ("version_workflow_id") REFERENCES "public"."workflows"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_amendments_v" ADD CONSTRAINT "_amendments_v_parent_id_amendments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."amendments"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_sources_v" ADD CONSTRAINT "_sources_v_parent_id_sources_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."sources"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "knowledge_items_rels" ADD CONSTRAINT "knowledge_items_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."knowledge_items"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "knowledge_items_rels" ADD CONSTRAINT "knowledge_items_rels_sources_fk" FOREIGN KEY ("sources_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "_knowledge_items_v" ADD CONSTRAINT "_knowledge_items_v_parent_id_knowledge_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."knowledge_items"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_knowledge_items_v_rels" ADD CONSTRAINT "_knowledge_items_v_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."_knowledge_items_v"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "_knowledge_items_v_rels" ADD CONSTRAINT "_knowledge_items_v_rels_sources_fk" FOREIGN KEY ("sources_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "records_rels" ADD CONSTRAINT "records_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."records"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "records_rels" ADD CONSTRAINT "records_rels_sources_fk" FOREIGN KEY ("sources_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "records_rels" ADD CONSTRAINT "records_rels_workflows_fk" FOREIGN KEY ("workflows_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "_records_v" ADD CONSTRAINT "_records_v_parent_id_records_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."records"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_records_v_rels" ADD CONSTRAINT "_records_v_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."_records_v"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "_records_v_rels" ADD CONSTRAINT "_records_v_rels_sources_fk" FOREIGN KEY ("sources_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "_records_v_rels" ADD CONSTRAINT "_records_v_rels_workflows_fk" FOREIGN KEY ("workflows_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "_milestones_v" ADD CONSTRAINT "_milestones_v_parent_id_milestones_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."milestones"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_status_updates_v" ADD CONSTRAINT "_status_updates_v_parent_id_status_updates_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."status_updates"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_agent_rules_v" ADD CONSTRAINT "_agent_rules_v_parent_id_agent_rules_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."agent_rules"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "_discussion_items_v" ADD CONSTRAINT "_discussion_items_v_parent_id_discussion_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."discussion_items"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "change_proposals" ADD CONSTRAINT "change_proposals_proposed_by_id_users_id_fk" FOREIGN KEY ("proposed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_locked_documents"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_api_keys_fk" FOREIGN KEY ("api_keys_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_mcp_usage_events_fk" FOREIGN KEY ("mcp_usage_events_id") REFERENCES "public"."mcp_usage_events"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_sections_fk" FOREIGN KEY ("sections_id") REFERENCES "public"."sections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_branding_pages_fk" FOREIGN KEY ("branding_pages_id") REFERENCES "public"."branding_pages"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_workflows_fk" FOREIGN KEY ("workflows_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_wiki_pages_fk" FOREIGN KEY ("wiki_pages_id") REFERENCES "public"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_amendments_fk" FOREIGN KEY ("amendments_id") REFERENCES "public"."amendments"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_sources_fk" FOREIGN KEY ("sources_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_knowledge_items_fk" FOREIGN KEY ("knowledge_items_id") REFERENCES "public"."knowledge_items"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_records_fk" FOREIGN KEY ("records_id") REFERENCES "public"."records"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_milestones_fk" FOREIGN KEY ("milestones_id") REFERENCES "public"."milestones"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_status_updates_fk" FOREIGN KEY ("status_updates_id") REFERENCES "public"."status_updates"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_agent_rules_fk" FOREIGN KEY ("agent_rules_id") REFERENCES "public"."agent_rules"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_discussion_items_fk" FOREIGN KEY ("discussion_items_id") REFERENCES "public"."discussion_items"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_relations_fk" FOREIGN KEY ("relations_id") REFERENCES "public"."relations"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_change_proposals_fk" FOREIGN KEY ("change_proposals_id") REFERENCES "public"."change_proposals"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_preferences"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "overview_repositories" ADD CONSTRAINT "overview_repositories_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."overview"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "users_section_scopes_order_idx" ON "users_section_scopes" USING btree ("order");
CREATE INDEX "users_section_scopes_parent_idx" ON "users_section_scopes" USING btree ("parent_id");
CREATE INDEX "users_sessions_order_idx" ON "users_sessions" USING btree ("_order");
CREATE INDEX "users_sessions_parent_id_idx" ON "users_sessions" USING btree ("_parent_id");
CREATE INDEX "users_updated_at_idx" ON "users" USING btree ("updated_at");
CREATE INDEX "users_created_at_idx" ON "users" USING btree ("created_at");
CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");
CREATE INDEX "api_keys_scopes_order_idx" ON "api_keys_scopes" USING btree ("order");
CREATE INDEX "api_keys_scopes_parent_idx" ON "api_keys_scopes" USING btree ("parent_id");
CREATE INDEX "api_keys_section_scopes_order_idx" ON "api_keys_section_scopes" USING btree ("order");
CREATE INDEX "api_keys_section_scopes_parent_idx" ON "api_keys_section_scopes" USING btree ("parent_id");
CREATE UNIQUE INDEX "api_keys_key_id_idx" ON "api_keys" USING btree ("key_id");
CREATE INDEX "api_keys_created_by_idx" ON "api_keys" USING btree ("created_by_id");
CREATE INDEX "api_keys_updated_at_idx" ON "api_keys" USING btree ("updated_at");
CREATE INDEX "api_keys_created_at_idx" ON "api_keys" USING btree ("created_at");
CREATE INDEX "mcp_usage_events_key_id_idx" ON "mcp_usage_events" USING btree ("key_id");
CREATE INDEX "mcp_usage_events_tool_name_idx" ON "mcp_usage_events" USING btree ("tool_name");
CREATE INDEX "mcp_usage_events_updated_at_idx" ON "mcp_usage_events" USING btree ("updated_at");
CREATE INDEX "mcp_usage_events_created_at_idx" ON "mcp_usage_events" USING btree ("created_at");
CREATE UNIQUE INDEX "sections_slug_idx" ON "sections" USING btree ("slug");
CREATE INDEX "sections_updated_at_idx" ON "sections" USING btree ("updated_at");
CREATE INDEX "sections_created_at_idx" ON "sections" USING btree ("created_at");
CREATE UNIQUE INDEX "branding_pages_slug_idx" ON "branding_pages" USING btree ("slug");
CREATE INDEX "branding_pages_updated_at_idx" ON "branding_pages" USING btree ("updated_at");
CREATE INDEX "branding_pages_created_at_idx" ON "branding_pages" USING btree ("created_at");
CREATE INDEX "branding_pages__status_idx" ON "branding_pages" USING btree ("_status");
CREATE INDEX "_branding_pages_v_parent_idx" ON "_branding_pages_v" USING btree ("parent_id");
CREATE INDEX "_branding_pages_v_version_version_slug_idx" ON "_branding_pages_v" USING btree ("version_slug");
CREATE INDEX "_branding_pages_v_version_version_updated_at_idx" ON "_branding_pages_v" USING btree ("version_updated_at");
CREATE INDEX "_branding_pages_v_version_version_created_at_idx" ON "_branding_pages_v" USING btree ("version_created_at");
CREATE INDEX "_branding_pages_v_version_version__status_idx" ON "_branding_pages_v" USING btree ("version__status");
CREATE INDEX "_branding_pages_v_created_at_idx" ON "_branding_pages_v" USING btree ("created_at");
CREATE INDEX "_branding_pages_v_updated_at_idx" ON "_branding_pages_v" USING btree ("updated_at");
CREATE INDEX "_branding_pages_v_latest_idx" ON "_branding_pages_v" USING btree ("latest");
CREATE UNIQUE INDEX "workflows_slug_idx" ON "workflows" USING btree ("slug");
CREATE INDEX "workflows_updated_at_idx" ON "workflows" USING btree ("updated_at");
CREATE INDEX "workflows_created_at_idx" ON "workflows" USING btree ("created_at");
CREATE INDEX "workflows__status_idx" ON "workflows" USING btree ("_status");
CREATE INDEX "_workflows_v_parent_idx" ON "_workflows_v" USING btree ("parent_id");
CREATE INDEX "_workflows_v_version_version_slug_idx" ON "_workflows_v" USING btree ("version_slug");
CREATE INDEX "_workflows_v_version_version_updated_at_idx" ON "_workflows_v" USING btree ("version_updated_at");
CREATE INDEX "_workflows_v_version_version_created_at_idx" ON "_workflows_v" USING btree ("version_created_at");
CREATE INDEX "_workflows_v_version_version__status_idx" ON "_workflows_v" USING btree ("version__status");
CREATE INDEX "_workflows_v_created_at_idx" ON "_workflows_v" USING btree ("created_at");
CREATE INDEX "_workflows_v_updated_at_idx" ON "_workflows_v" USING btree ("updated_at");
CREATE INDEX "_workflows_v_latest_idx" ON "_workflows_v" USING btree ("latest");
CREATE UNIQUE INDEX "wiki_pages_slug_idx" ON "wiki_pages" USING btree ("slug");
CREATE INDEX "wiki_pages_workflow_idx" ON "wiki_pages" USING btree ("workflow_id");
CREATE INDEX "wiki_pages_updated_at_idx" ON "wiki_pages" USING btree ("updated_at");
CREATE INDEX "wiki_pages_created_at_idx" ON "wiki_pages" USING btree ("created_at");
CREATE INDEX "wiki_pages__status_idx" ON "wiki_pages" USING btree ("_status");
CREATE INDEX "_wiki_pages_v_parent_idx" ON "_wiki_pages_v" USING btree ("parent_id");
CREATE INDEX "_wiki_pages_v_version_version_slug_idx" ON "_wiki_pages_v" USING btree ("version_slug");
CREATE INDEX "_wiki_pages_v_version_version_workflow_idx" ON "_wiki_pages_v" USING btree ("version_workflow_id");
CREATE INDEX "_wiki_pages_v_version_version_updated_at_idx" ON "_wiki_pages_v" USING btree ("version_updated_at");
CREATE INDEX "_wiki_pages_v_version_version_created_at_idx" ON "_wiki_pages_v" USING btree ("version_created_at");
CREATE INDEX "_wiki_pages_v_version_version__status_idx" ON "_wiki_pages_v" USING btree ("version__status");
CREATE INDEX "_wiki_pages_v_created_at_idx" ON "_wiki_pages_v" USING btree ("created_at");
CREATE INDEX "_wiki_pages_v_updated_at_idx" ON "_wiki_pages_v" USING btree ("updated_at");
CREATE INDEX "_wiki_pages_v_latest_idx" ON "_wiki_pages_v" USING btree ("latest");
CREATE UNIQUE INDEX "amendments_external_id_idx" ON "amendments" USING btree ("external_id");
CREATE UNIQUE INDEX "amendments_slug_idx" ON "amendments" USING btree ("slug");
CREATE INDEX "amendments_updated_at_idx" ON "amendments" USING btree ("updated_at");
CREATE INDEX "amendments_created_at_idx" ON "amendments" USING btree ("created_at");
CREATE INDEX "amendments__status_idx" ON "amendments" USING btree ("_status");
CREATE INDEX "_amendments_v_parent_idx" ON "_amendments_v" USING btree ("parent_id");
CREATE INDEX "_amendments_v_version_version_external_id_idx" ON "_amendments_v" USING btree ("version_external_id");
CREATE INDEX "_amendments_v_version_version_slug_idx" ON "_amendments_v" USING btree ("version_slug");
CREATE INDEX "_amendments_v_version_version_updated_at_idx" ON "_amendments_v" USING btree ("version_updated_at");
CREATE INDEX "_amendments_v_version_version_created_at_idx" ON "_amendments_v" USING btree ("version_created_at");
CREATE INDEX "_amendments_v_version_version__status_idx" ON "_amendments_v" USING btree ("version__status");
CREATE INDEX "_amendments_v_created_at_idx" ON "_amendments_v" USING btree ("created_at");
CREATE INDEX "_amendments_v_updated_at_idx" ON "_amendments_v" USING btree ("updated_at");
CREATE INDEX "_amendments_v_latest_idx" ON "_amendments_v" USING btree ("latest");
CREATE UNIQUE INDEX "sources_slug_idx" ON "sources" USING btree ("slug");
CREATE UNIQUE INDEX "sources_canon_id_idx" ON "sources" USING btree ("canon_id");
CREATE INDEX "sources_updated_at_idx" ON "sources" USING btree ("updated_at");
CREATE INDEX "sources_created_at_idx" ON "sources" USING btree ("created_at");
CREATE INDEX "sources__status_idx" ON "sources" USING btree ("_status");
CREATE INDEX "_sources_v_parent_idx" ON "_sources_v" USING btree ("parent_id");
CREATE INDEX "_sources_v_version_version_slug_idx" ON "_sources_v" USING btree ("version_slug");
CREATE INDEX "_sources_v_version_version_canon_id_idx" ON "_sources_v" USING btree ("version_canon_id");
CREATE INDEX "_sources_v_version_version_updated_at_idx" ON "_sources_v" USING btree ("version_updated_at");
CREATE INDEX "_sources_v_version_version_created_at_idx" ON "_sources_v" USING btree ("version_created_at");
CREATE INDEX "_sources_v_version_version__status_idx" ON "_sources_v" USING btree ("version__status");
CREATE INDEX "_sources_v_created_at_idx" ON "_sources_v" USING btree ("created_at");
CREATE INDEX "_sources_v_updated_at_idx" ON "_sources_v" USING btree ("updated_at");
CREATE INDEX "_sources_v_latest_idx" ON "_sources_v" USING btree ("latest");
CREATE UNIQUE INDEX "knowledge_items_external_id_idx" ON "knowledge_items" USING btree ("external_id");
CREATE UNIQUE INDEX "knowledge_items_slug_idx" ON "knowledge_items" USING btree ("slug");
CREATE INDEX "knowledge_items_updated_at_idx" ON "knowledge_items" USING btree ("updated_at");
CREATE INDEX "knowledge_items_created_at_idx" ON "knowledge_items" USING btree ("created_at");
CREATE INDEX "knowledge_items__status_idx" ON "knowledge_items" USING btree ("_status");
CREATE INDEX "knowledge_items_rels_order_idx" ON "knowledge_items_rels" USING btree ("order");
CREATE INDEX "knowledge_items_rels_parent_idx" ON "knowledge_items_rels" USING btree ("parent_id");
CREATE INDEX "knowledge_items_rels_path_idx" ON "knowledge_items_rels" USING btree ("path");
CREATE INDEX "knowledge_items_rels_sources_id_idx" ON "knowledge_items_rels" USING btree ("sources_id");
CREATE INDEX "_knowledge_items_v_parent_idx" ON "_knowledge_items_v" USING btree ("parent_id");
CREATE INDEX "_knowledge_items_v_version_version_external_id_idx" ON "_knowledge_items_v" USING btree ("version_external_id");
CREATE INDEX "_knowledge_items_v_version_version_slug_idx" ON "_knowledge_items_v" USING btree ("version_slug");
CREATE INDEX "_knowledge_items_v_version_version_updated_at_idx" ON "_knowledge_items_v" USING btree ("version_updated_at");
CREATE INDEX "_knowledge_items_v_version_version_created_at_idx" ON "_knowledge_items_v" USING btree ("version_created_at");
CREATE INDEX "_knowledge_items_v_version_version__status_idx" ON "_knowledge_items_v" USING btree ("version__status");
CREATE INDEX "_knowledge_items_v_created_at_idx" ON "_knowledge_items_v" USING btree ("created_at");
CREATE INDEX "_knowledge_items_v_updated_at_idx" ON "_knowledge_items_v" USING btree ("updated_at");
CREATE INDEX "_knowledge_items_v_latest_idx" ON "_knowledge_items_v" USING btree ("latest");
CREATE INDEX "_knowledge_items_v_rels_order_idx" ON "_knowledge_items_v_rels" USING btree ("order");
CREATE INDEX "_knowledge_items_v_rels_parent_idx" ON "_knowledge_items_v_rels" USING btree ("parent_id");
CREATE INDEX "_knowledge_items_v_rels_path_idx" ON "_knowledge_items_v_rels" USING btree ("path");
CREATE INDEX "_knowledge_items_v_rels_sources_id_idx" ON "_knowledge_items_v_rels" USING btree ("sources_id");
CREATE UNIQUE INDEX "records_slug_idx" ON "records" USING btree ("slug");
CREATE INDEX "records_updated_at_idx" ON "records" USING btree ("updated_at");
CREATE INDEX "records_created_at_idx" ON "records" USING btree ("created_at");
CREATE INDEX "records__status_idx" ON "records" USING btree ("_status");
CREATE INDEX "records_rels_order_idx" ON "records_rels" USING btree ("order");
CREATE INDEX "records_rels_parent_idx" ON "records_rels" USING btree ("parent_id");
CREATE INDEX "records_rels_path_idx" ON "records_rels" USING btree ("path");
CREATE INDEX "records_rels_sources_id_idx" ON "records_rels" USING btree ("sources_id");
CREATE INDEX "records_rels_workflows_id_idx" ON "records_rels" USING btree ("workflows_id");
CREATE INDEX "_records_v_parent_idx" ON "_records_v" USING btree ("parent_id");
CREATE INDEX "_records_v_version_version_slug_idx" ON "_records_v" USING btree ("version_slug");
CREATE INDEX "_records_v_version_version_updated_at_idx" ON "_records_v" USING btree ("version_updated_at");
CREATE INDEX "_records_v_version_version_created_at_idx" ON "_records_v" USING btree ("version_created_at");
CREATE INDEX "_records_v_version_version__status_idx" ON "_records_v" USING btree ("version__status");
CREATE INDEX "_records_v_created_at_idx" ON "_records_v" USING btree ("created_at");
CREATE INDEX "_records_v_updated_at_idx" ON "_records_v" USING btree ("updated_at");
CREATE INDEX "_records_v_latest_idx" ON "_records_v" USING btree ("latest");
CREATE INDEX "_records_v_rels_order_idx" ON "_records_v_rels" USING btree ("order");
CREATE INDEX "_records_v_rels_parent_idx" ON "_records_v_rels" USING btree ("parent_id");
CREATE INDEX "_records_v_rels_path_idx" ON "_records_v_rels" USING btree ("path");
CREATE INDEX "_records_v_rels_sources_id_idx" ON "_records_v_rels" USING btree ("sources_id");
CREATE INDEX "_records_v_rels_workflows_id_idx" ON "_records_v_rels" USING btree ("workflows_id");
CREATE UNIQUE INDEX "milestones_slug_idx" ON "milestones" USING btree ("slug");
CREATE INDEX "milestones_updated_at_idx" ON "milestones" USING btree ("updated_at");
CREATE INDEX "milestones_created_at_idx" ON "milestones" USING btree ("created_at");
CREATE INDEX "milestones__status_idx" ON "milestones" USING btree ("_status");
CREATE INDEX "_milestones_v_parent_idx" ON "_milestones_v" USING btree ("parent_id");
CREATE INDEX "_milestones_v_version_version_slug_idx" ON "_milestones_v" USING btree ("version_slug");
CREATE INDEX "_milestones_v_version_version_updated_at_idx" ON "_milestones_v" USING btree ("version_updated_at");
CREATE INDEX "_milestones_v_version_version_created_at_idx" ON "_milestones_v" USING btree ("version_created_at");
CREATE INDEX "_milestones_v_version_version__status_idx" ON "_milestones_v" USING btree ("version__status");
CREATE INDEX "_milestones_v_created_at_idx" ON "_milestones_v" USING btree ("created_at");
CREATE INDEX "_milestones_v_updated_at_idx" ON "_milestones_v" USING btree ("updated_at");
CREATE INDEX "_milestones_v_latest_idx" ON "_milestones_v" USING btree ("latest");
CREATE UNIQUE INDEX "status_updates_slug_idx" ON "status_updates" USING btree ("slug");
CREATE INDEX "status_updates_updated_at_idx" ON "status_updates" USING btree ("updated_at");
CREATE INDEX "status_updates_created_at_idx" ON "status_updates" USING btree ("created_at");
CREATE INDEX "status_updates__status_idx" ON "status_updates" USING btree ("_status");
CREATE INDEX "_status_updates_v_parent_idx" ON "_status_updates_v" USING btree ("parent_id");
CREATE INDEX "_status_updates_v_version_version_slug_idx" ON "_status_updates_v" USING btree ("version_slug");
CREATE INDEX "_status_updates_v_version_version_updated_at_idx" ON "_status_updates_v" USING btree ("version_updated_at");
CREATE INDEX "_status_updates_v_version_version_created_at_idx" ON "_status_updates_v" USING btree ("version_created_at");
CREATE INDEX "_status_updates_v_version_version__status_idx" ON "_status_updates_v" USING btree ("version__status");
CREATE INDEX "_status_updates_v_created_at_idx" ON "_status_updates_v" USING btree ("created_at");
CREATE INDEX "_status_updates_v_updated_at_idx" ON "_status_updates_v" USING btree ("updated_at");
CREATE INDEX "_status_updates_v_latest_idx" ON "_status_updates_v" USING btree ("latest");
CREATE UNIQUE INDEX "agent_rules_slug_idx" ON "agent_rules" USING btree ("slug");
CREATE INDEX "agent_rules_updated_at_idx" ON "agent_rules" USING btree ("updated_at");
CREATE INDEX "agent_rules_created_at_idx" ON "agent_rules" USING btree ("created_at");
CREATE INDEX "agent_rules__status_idx" ON "agent_rules" USING btree ("_status");
CREATE INDEX "_agent_rules_v_parent_idx" ON "_agent_rules_v" USING btree ("parent_id");
CREATE INDEX "_agent_rules_v_version_version_slug_idx" ON "_agent_rules_v" USING btree ("version_slug");
CREATE INDEX "_agent_rules_v_version_version_updated_at_idx" ON "_agent_rules_v" USING btree ("version_updated_at");
CREATE INDEX "_agent_rules_v_version_version_created_at_idx" ON "_agent_rules_v" USING btree ("version_created_at");
CREATE INDEX "_agent_rules_v_version_version__status_idx" ON "_agent_rules_v" USING btree ("version__status");
CREATE INDEX "_agent_rules_v_created_at_idx" ON "_agent_rules_v" USING btree ("created_at");
CREATE INDEX "_agent_rules_v_updated_at_idx" ON "_agent_rules_v" USING btree ("updated_at");
CREATE INDEX "_agent_rules_v_latest_idx" ON "_agent_rules_v" USING btree ("latest");
CREATE UNIQUE INDEX "discussion_items_slug_idx" ON "discussion_items" USING btree ("slug");
CREATE INDEX "discussion_items_updated_at_idx" ON "discussion_items" USING btree ("updated_at");
CREATE INDEX "discussion_items_created_at_idx" ON "discussion_items" USING btree ("created_at");
CREATE INDEX "discussion_items__status_idx" ON "discussion_items" USING btree ("_status");
CREATE INDEX "_discussion_items_v_parent_idx" ON "_discussion_items_v" USING btree ("parent_id");
CREATE INDEX "_discussion_items_v_version_version_slug_idx" ON "_discussion_items_v" USING btree ("version_slug");
CREATE INDEX "_discussion_items_v_version_version_updated_at_idx" ON "_discussion_items_v" USING btree ("version_updated_at");
CREATE INDEX "_discussion_items_v_version_version_created_at_idx" ON "_discussion_items_v" USING btree ("version_created_at");
CREATE INDEX "_discussion_items_v_version_version__status_idx" ON "_discussion_items_v" USING btree ("version__status");
CREATE INDEX "_discussion_items_v_created_at_idx" ON "_discussion_items_v" USING btree ("created_at");
CREATE INDEX "_discussion_items_v_updated_at_idx" ON "_discussion_items_v" USING btree ("updated_at");
CREATE INDEX "_discussion_items_v_latest_idx" ON "_discussion_items_v" USING btree ("latest");
CREATE INDEX "relations_updated_at_idx" ON "relations" USING btree ("updated_at");
CREATE INDEX "relations_created_at_idx" ON "relations" USING btree ("created_at");
CREATE INDEX "change_proposals_proposed_by_idx" ON "change_proposals" USING btree ("proposed_by_id");
CREATE INDEX "change_proposals_updated_at_idx" ON "change_proposals" USING btree ("updated_at");
CREATE INDEX "change_proposals_created_at_idx" ON "change_proposals" USING btree ("created_at");
CREATE UNIQUE INDEX "payload_kv_key_idx" ON "payload_kv" USING btree ("key");
CREATE INDEX "payload_locked_documents_global_slug_idx" ON "payload_locked_documents" USING btree ("global_slug");
CREATE INDEX "payload_locked_documents_updated_at_idx" ON "payload_locked_documents" USING btree ("updated_at");
CREATE INDEX "payload_locked_documents_created_at_idx" ON "payload_locked_documents" USING btree ("created_at");
CREATE INDEX "payload_locked_documents_rels_order_idx" ON "payload_locked_documents_rels" USING btree ("order");
CREATE INDEX "payload_locked_documents_rels_parent_idx" ON "payload_locked_documents_rels" USING btree ("parent_id");
CREATE INDEX "payload_locked_documents_rels_path_idx" ON "payload_locked_documents_rels" USING btree ("path");
CREATE INDEX "payload_locked_documents_rels_users_id_idx" ON "payload_locked_documents_rels" USING btree ("users_id");
CREATE INDEX "payload_locked_documents_rels_api_keys_id_idx" ON "payload_locked_documents_rels" USING btree ("api_keys_id");
CREATE INDEX "payload_locked_documents_rels_mcp_usage_events_id_idx" ON "payload_locked_documents_rels" USING btree ("mcp_usage_events_id");
CREATE INDEX "payload_locked_documents_rels_sections_id_idx" ON "payload_locked_documents_rels" USING btree ("sections_id");
CREATE INDEX "payload_locked_documents_rels_branding_pages_id_idx" ON "payload_locked_documents_rels" USING btree ("branding_pages_id");
CREATE INDEX "payload_locked_documents_rels_workflows_id_idx" ON "payload_locked_documents_rels" USING btree ("workflows_id");
CREATE INDEX "payload_locked_documents_rels_wiki_pages_id_idx" ON "payload_locked_documents_rels" USING btree ("wiki_pages_id");
CREATE INDEX "payload_locked_documents_rels_amendments_id_idx" ON "payload_locked_documents_rels" USING btree ("amendments_id");
CREATE INDEX "payload_locked_documents_rels_sources_id_idx" ON "payload_locked_documents_rels" USING btree ("sources_id");
CREATE INDEX "payload_locked_documents_rels_knowledge_items_id_idx" ON "payload_locked_documents_rels" USING btree ("knowledge_items_id");
CREATE INDEX "payload_locked_documents_rels_records_id_idx" ON "payload_locked_documents_rels" USING btree ("records_id");
CREATE INDEX "payload_locked_documents_rels_milestones_id_idx" ON "payload_locked_documents_rels" USING btree ("milestones_id");
CREATE INDEX "payload_locked_documents_rels_status_updates_id_idx" ON "payload_locked_documents_rels" USING btree ("status_updates_id");
CREATE INDEX "payload_locked_documents_rels_agent_rules_id_idx" ON "payload_locked_documents_rels" USING btree ("agent_rules_id");
CREATE INDEX "payload_locked_documents_rels_discussion_items_id_idx" ON "payload_locked_documents_rels" USING btree ("discussion_items_id");
CREATE INDEX "payload_locked_documents_rels_relations_id_idx" ON "payload_locked_documents_rels" USING btree ("relations_id");
CREATE INDEX "payload_locked_documents_rels_change_proposals_id_idx" ON "payload_locked_documents_rels" USING btree ("change_proposals_id");
CREATE INDEX "payload_preferences_key_idx" ON "payload_preferences" USING btree ("key");
CREATE INDEX "payload_preferences_updated_at_idx" ON "payload_preferences" USING btree ("updated_at");
CREATE INDEX "payload_preferences_created_at_idx" ON "payload_preferences" USING btree ("created_at");
CREATE INDEX "payload_preferences_rels_order_idx" ON "payload_preferences_rels" USING btree ("order");
CREATE INDEX "payload_preferences_rels_parent_idx" ON "payload_preferences_rels" USING btree ("parent_id");
CREATE INDEX "payload_preferences_rels_path_idx" ON "payload_preferences_rels" USING btree ("path");
CREATE INDEX "payload_preferences_rels_users_id_idx" ON "payload_preferences_rels" USING btree ("users_id");
CREATE INDEX "payload_migrations_updated_at_idx" ON "payload_migrations" USING btree ("updated_at");
CREATE INDEX "payload_migrations_created_at_idx" ON "payload_migrations" USING btree ("created_at");
CREATE INDEX "overview_repositories_order_idx" ON "overview_repositories" USING btree ("_order");
CREATE INDEX "overview_repositories_parent_id_idx" ON "overview_repositories" USING btree ("_parent_id");
