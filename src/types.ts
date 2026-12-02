export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_PASSWORD_HASH?: string;
  JWT_SECRET?: string;
  ADMIN_PATH?: string;
  ROOT_BEHAVIOR?: string;
  SUB_PREFIX?: string;
}

export interface UserRow {
  id: number;
  name: string;
  token: string;
  profile_title: string | null;
  is_active: number;
  expires_at: number | null;
  traffic_limit_gb: number | null;
  note: string;
  announce: string;
  max_devices: number | null;
  last_fetched_at: number | null;
  fetch_count: number;
  last_user_agent: string;
  last_country: string;
  created_at: number;
  updated_at: number;
}

export interface UserWithStats extends UserRow {
  links_count: number;
  active_links_count: number;
  devices_count: number;
}

export interface UserDeviceRow {
  id: number;
  user_id: number;
  hwid: string;
  user_agent: string;
  device_os: string;
  country: string;
  first_seen_at: number;
  last_seen_at: number;
  fetch_count: number;
}

export interface LinkRow {
  id: number;
  user_id: number;
  url: string;
  label: string;
  scheme: string;
  is_active: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface RoutingLinkRow {
  id: number;
  url: string;
  label: string;
  scheme: string;
  is_active: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface SettingRow {
  key: string;
  value: string;
}

export type ExpiredBehavior = 'http_403' | 'empty';
export type RoutingPosition = 'after' | 'before';

export interface GlobalSettings {
  default_profile_title: string;
  update_interval_hours: string;
  support_url: string;
  web_page_url: string;
  announce: string;
  expired_behavior: ExpiredBehavior;
  routing_position: RoutingPosition;
}

export interface AuthAttemptRow {
  ip: string;
  failed_count: number;
  locked_until: number;
  updated_at: number;
}
