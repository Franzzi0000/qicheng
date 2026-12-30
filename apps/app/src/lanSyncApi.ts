import { invoke } from "@tauri-apps/api/core";

export type HostStartInput = { deviceId: string; deviceCode: string; deviceName: string };

export type HostStartResult = {
  port: number;
  addresses: string[];
  syncCode: string;
  expiresAt: number;
};

export type PendingClient = {
  deviceId: string;
  deviceName: string;
  remoteAddr: string;
};

export type LanSyncEvent = {
  kind: "message" | "disconnected" | "notice" | "error" | string;
  data?: string | null;
  message?: string | null;
};

export type HostPollResult = {
  status: "waiting" | "pending" | "connected" | "expired" | "stopped" | string;
  pendingClient?: PendingClient | null;
  clientName?: string | null;
  events: LanSyncEvent[];
  syncCode: string;
  expiresAt: number;
  error?: string | null;
};

export type DiscoveredDevice = {
  deviceId: string;
  deviceCode: string;
  deviceName: string;
  address: string;
};

export type ClientConnectInput = {
  address: string;
  deviceCode: string;
  syncCode: string;
  clientId: string;
  clientName: string;
};

export type ClientConnectResult = {
  serverDeviceId: string;
  serverName: string;
  remoteAddr: string;
};

export type ClientPollResult = {
  events: LanSyncEvent[];
  connected: boolean;
};

export const lanSyncApi = {
  hostStart: (input: HostStartInput) => invoke<HostStartResult>("lan_sync_host_start", { input }),
  hostStop: () => invoke<void>("lan_sync_host_stop"),
  hostPoll: () => invoke<HostPollResult>("lan_sync_host_poll"),
  hostApprove: (approve: boolean) => invoke<void>("lan_sync_host_approve", { approve }),
  hostSend: (message: string) => invoke<void>("lan_sync_host_send", { message }),
  discover: () => invoke<DiscoveredDevice[]>("lan_sync_discover"),
  clientConnect: (input: ClientConnectInput) => invoke<ClientConnectResult>("lan_sync_client_connect", { input }),
  clientPoll: () => invoke<ClientPollResult>("lan_sync_client_poll"),
  clientSend: (message: string) => invoke<void>("lan_sync_client_send", { message }),
  clientClose: () => invoke<void>("lan_sync_client_close"),
};