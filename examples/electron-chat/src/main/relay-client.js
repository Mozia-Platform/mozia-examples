// The chat relay over HTTP, from the main process. Every call carries the app user's session
// as `Authorization: Bearer`; the relay asks Mozia Core who that is. Errors come back in the
// same shape the renderer shows for Core's errors: { code, status, message, retryAfter? }.

export class RelayError extends Error {
  constructor({ code, status, message, retryAfter }) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function createRelayClient(baseURL, { timeoutMs = 15000, fetchImpl = fetch } = {}) {
  async function call(method, path, token, body) {
    let res;
    try {
      res = await fetchImpl(`${baseURL}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError';
      throw new RelayError({
        code: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
        status: 0,
        message: timedOut ? 'The chat relay did not answer in time.' : 'The chat relay could not be reached.',
      });
    }
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    if (res.ok && json?.success === true) return json.data;
    const retry = Number(res.headers.get('Retry-After'));
    throw new RelayError({
      code: typeof json?.code === 'string' ? json.code : `HTTP_${res.status}`,
      status: res.status,
      message: typeof json?.message === 'string' ? json.message : `The chat relay answered ${res.status}.`,
      retryAfter: Number.isFinite(retry) && retry > 0 ? retry : undefined,
    });
  }

  return {
    register: (token, discoverable = true) => call('POST', '/v1/me', token, { discoverable }),
    directory: (token) => call('GET', '/v1/directory', token),
    createConversation: (token, title, memberIds) => call('POST', '/v1/conversations', token, { title, member_ids: memberIds }),
    send: (token, conversationId, body, clientMsgId) =>
      call('POST', `/v1/conversations/${conversationId}/messages`, token, { body, client_msg_id: clientMsgId }),
    changeMembers: (token, conversationId, add, remove) =>
      call('POST', `/v1/conversations/${conversationId}/members`, token, { add, remove }),
  };
}
