// The chat relay over HTTP. Every call carries the app user's session as a bearer token; the
// relay asks Mozia Core who that is. Errors use the shape the app shows for Core's errors.

export class RelayError extends Error {
  constructor(public code: string, public status: number, message: string, public retryAfter?: number) {
    super(message);
  }
}

export interface SentMessage {
  id: number;
  conversation_id: number;
  sender_id: number;
  client_msg_id?: string;
}

export function createRelayClient(baseURL: string, { timeoutMs = 15000, fetchImpl = fetch } = {}) {
  async function call<T>(method: string, path: string, token: string, body?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(`${baseURL}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      const timedOut = controller.signal.aborted;
      throw new RelayError(timedOut ? 'TIMEOUT' : 'NETWORK_ERROR', 0,
        timedOut ? 'The chat relay did not answer in time.' : 'The chat relay could not be reached.');
    } finally {
      clearTimeout(timer);
    }
    let json: { success?: boolean; data?: T; code?: unknown; message?: unknown } | null = null;
    try { json = await res.json(); } catch { json = null; }
    if (res.ok && json?.success === true) return json.data as T;
    const retry = Number(res.headers.get('Retry-After'));
    throw new RelayError(
      typeof json?.code === 'string' ? json.code : `HTTP_${res.status}`,
      res.status,
      typeof json?.message === 'string' ? json.message : `The chat relay answered ${res.status}.`,
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
    );
  }

  return {
    register: (token: string) => call<{ id: number }>('POST', '/v1/me', token, { discoverable: true }),
    directory: (token: string) => call<{ id: number; name: string | null }[]>('GET', '/v1/directory', token),
    createConversation: (token: string, title: string, memberIds: number[]) =>
      call<{ id: number }>('POST', '/v1/conversations', token, { title, member_ids: memberIds }),
    send: (token: string, conversationId: number, body: string, clientMsgId: string) =>
      call<SentMessage>('POST', `/v1/conversations/${conversationId}/messages`, token, { body, client_msg_id: clientMsgId }),
    changeMembers: (token: string, conversationId: number, add: number[], remove: number[]) =>
      call<{ rewrite: 'complete' | 'pending' }>('POST', `/v1/conversations/${conversationId}/members`, token, { add, remove }),
  };
}

export type RelayClient = ReturnType<typeof createRelayClient>;
