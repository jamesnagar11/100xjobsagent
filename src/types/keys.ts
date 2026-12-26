export interface OpenRouterBudget {
  scope: string;
  guardrail_id: string | null;
  budget_id: string | null;
  limit_usd: number | null;
  spend_usd: number;
  remaining_usd: number | null;
  reset_interval: 'daily' | 'weekly' | 'monthly' | string | null;
  resets_at: string | null;
  include_byok: boolean;
}

export interface FreeModelDailyRequests {
  used: number;
  limit: number;
  remaining: number;
}

export interface OpenRouterKeyData {
  label: string;
  is_management_key: boolean;
  is_provisioning_key: boolean;
  
  // Key-level USD spending limits
  limit: number | null;
  limit_reset: 'daily' | 'weekly' | 'monthly' | string | null;
  limit_remaining: number | null;
  include_byok_in_limit: boolean;

  // Detailed budget objects (optional for forward/backward safety)
  budgets?: OpenRouterBudget[];
  effective_budget?: OpenRouterBudget | null;

  // USD usage tracking
  usage: number;
  usage_daily: number;
  usage_weekly: number;
  usage_monthly: number;
  byok_usage: number;
  byok_usage_daily: number;
  byok_usage_weekly: number;
  byok_usage_monthly: number;

  // Account tier & free-model daily request quota
  is_free_tier: boolean;
  free_model_daily_requests?: FreeModelDailyRequests;

  // Metadata & policies
  expires_at: string | null;
  creator_user_id?: string | null;
  organization_id?: string | null;
  workspace_id?: string | null;
  allowed_data_regions?: string[];
  data_policy?: {
    zdr_required: Record<string, boolean>;
    free_model_training_disabled: boolean;
    paid_model_training_disabled: boolean;
  };
  rate_limit?: {
    requests: number;
    interval: string;
    note?: string;
  };
}

export interface OpenRouterKeyResponse {
  data: OpenRouterKeyData;
}
///////////////////////


export interface FreeRequestsQuota {
  used: number;
  remaining: number | null;
  limit: number | null;
}

export interface KeyUsageStatus {
  isFreeTier: boolean;
  freeRequests: FreeRequestsQuota;
}

export type Key = {
  apikey: string,
  cap: number,
  usageStatus: KeyUsageStatus,
  lastChecked: Date,
}