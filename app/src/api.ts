import { NativeModules, Platform } from 'react-native';

function resolveDefaultApiUrl(): string {
  const scriptURL: string | undefined = NativeModules.SourceCode?.scriptURL;
  if (scriptURL) {
    const match = scriptURL.match(/^https?:\/\/([^/:]+)/);
    if (match && match[1]) {
      return `http://${match[1]}:3000`;
    }
  }
  return Platform.OS === 'android' ? 'http://10.0.2.2:3000' : 'http://localhost:3000';
}

export const DEFAULT_API_URL = resolveDefaultApiUrl();

export interface OtpRequestResponse {
  message: string;
  expires_in_seconds: number;
  dev_otp?: string;
}

export interface OtpVerifyResponse {
  token: string;
  user: {
    id: string;
    phone: string;
    name: string;
    balance: number;
  };
}

export interface WalletResponse {
  balance: number;
  currency: string;
  rate_per_minute: number;
}

export interface TopupResponse {
  credited: number;
  balance: number;
  currency: string;
}

export interface Listener {
  id: string;
  name: string;
}

export interface CallStateResponse {
  call_id: string;
  listener_id?: string;
  listener_name?: string;
  status: 'active' | 'ended';
  end_reason: string | null;
  elapsed_seconds: number;
  billed_minutes: number;
  total_charged: number;
  balance: number;
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function requestOtp(baseUrl: string, phone: string) {
  return requestJson<OtpRequestResponse>(`${baseUrl}/auth/otp/request`, {
    method: 'POST',
    body: JSON.stringify({ phone }),
  });
}

export function verifyOtp(baseUrl: string, phone: string, code: string) {
  return requestJson<OtpVerifyResponse>(`${baseUrl}/auth/otp/verify`, {
    method: 'POST',
    body: JSON.stringify({ phone, code }),
  });
}

export function getWallet(baseUrl: string, token: string) {
  return requestJson<WalletResponse>(`${baseUrl}/wallet`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function topUpWallet(baseUrl: string, token: string, amount: number) {
  return requestJson<TopupResponse>(`${baseUrl}/wallet/topups`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ amount }),
  });
}

export function getListeners(baseUrl: string, token: string) {
  return requestJson<{ listeners: Listener[] }>(`${baseUrl}/listeners`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function startCall(
  baseUrl: string,
  token: string,
  listenerId: string,
  idempotencyKey: string
) {
  return requestJson<CallStateResponse>(`${baseUrl}/calls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ listener_id: listenerId }),
  });
}

export function sendHeartbeat(baseUrl: string, token: string, callId: string) {
  return requestJson<CallStateResponse>(`${baseUrl}/calls/${callId}/heartbeat`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function endCall(baseUrl: string, token: string, callId: string) {
  return requestJson<CallStateResponse>(`${baseUrl}/calls/${callId}/end`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}
