// Port of ios/Sources/NexdoCore/APIClient.swift. Messages and error precedence match the Swift client;
// error codes match src/lib/http.ts and the auth routes on the server.

export type ApiErrorCode =
  | 'EMAIL_NOT_VERIFIED'
  | 'SCHEDULE_WARNING'
  | 'SIGNED_OUT'
  | 'INSECURE_URL'
  | 'INVALID_RESPONSE'
  | 'NETWORK'
  | 'VOICE_MONTHLY_LIMIT_REACHED';

/**
 * The receipt a 429 `VOICE_MONTHLY_LIMIT_REACHED` carries (94da063, `voiceAllowanceResponse`,
 * src/server/voice/usage.ts:43-51) — the same shape as `GET /api/voice/usage`.
 */
export type VoiceLimitReceipt = { month: string; usedSeconds: number; limitMinutes: number; remainingSeconds: number; asOf: string };

export class ApiError extends Error {
  readonly status: number;
  readonly code?: ApiErrorCode;
  /** Present for SCHEDULE_WARNING: the conflicts to show before retrying with `allowScheduleConflict: true`. */
  readonly warnings?: string[];
  /** Present for EMAIL_NOT_VERIFIED: the account email the verification code was sent to. */
  readonly email?: string;
  readonly verificationProof?: string;
  /** Present for VOICE_MONTHLY_LIMIT_REACHED: this month's usage, as of the refusal. */
  readonly voiceUsage?: VoiceLimitReceipt;

  constructor(init: { status: number; message: string; code?: ApiErrorCode; warnings?: string[]; email?: string; verificationProof?: string; voiceUsage?: VoiceLimitReceipt }) {
    super(init.message);
    Object.setPrototypeOf(this, ApiError.prototype);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.warnings = init.warnings;
    this.email = init.email;
    this.verificationProof = init.verificationProof;
    this.voiceUsage = init.voiceUsage;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/**
 * 94da063: the month's 100 voice minutes are used up. Every paid voice route — the realtime task and
 * transcription sessions, /api/speech and /api/transcribe — answers 429 with this code BEFORE calling
 * the provider, and the message ("You have used your 100 minutes of voice this month. …") is the one
 * to show. Typing still works.
 */
export function isVoiceLimitReached(error: unknown): error is ApiError {
  return isApiError(error) && error.code === 'VOICE_MONTHLY_LIMIT_REACHED';
}

/** The JSON error body of a voice route, as an `ApiError` when it is the monthly limit; else `null`. */
export function voiceLimitError(status: number, payload: unknown): ApiError | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const body = payload as Record<string, unknown>;
  if (body.code !== 'VOICE_MONTHLY_LIMIT_REACHED' || typeof body.error !== 'string' || body.error === '') return null;
  const receipt =
    typeof body.month === 'string' && typeof body.usedSeconds === 'number' && typeof body.limitMinutes === 'number' && typeof body.remainingSeconds === 'number' && typeof body.asOf === 'string'
      ? { month: body.month, usedSeconds: body.usedSeconds, limitMinutes: body.limitMinutes, remainingSeconds: body.remainingSeconds, asOf: body.asOf }
      : undefined;
  return new ApiError({ status, code: 'VOICE_MONTHLY_LIMIT_REACHED', message: body.error, voiceUsage: receipt });
}

export const messages = {
  insecureUrl: 'A secure server address is required.',
  signedOut: 'Your session has expired. Please sign in again.',
  invalidResponse: 'The server returned an unexpected response. Please try again later.',
  network: 'Nexdo could not reach the server. Check your connection and try again.',
  response: (status: number) =>
    status === 409
      ? 'Your schedule changed or could not be refreshed. Ask for a fresh plan before making changes.'
      : `The request could not be completed (${status}). Refresh to check the current state before retrying.`,
};

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type RequestOptions = {
  method?: HttpMethod;
  body?: unknown;
  /** Map 401 and redirects to /login to SIGNED_OUT. Turn off for sign-in, where 401 means wrong credentials. */
  signedOutOn401?: boolean;
  timeoutMs?: number;
};

/**
 * One request/response pair, reported to `onExchange` for diagnostics.
 *
 * Phase 10 removed the development screen that consumed this, but the hook stays: it is the only
 * place a caller can see the status, the Set-Cookie visibility and the timing of a request, and it
 * costs nothing when nobody subscribes.
 */
export type Exchange = {
  method: HttpMethod;
  path: string;
  status: number | null;
  setCookieVisible: boolean;
  bodyText: string;
  durationMs: number;
  error?: string;
};

export type ApiClientOptions = {
  baseUrl: string;
  fetch?: typeof fetch;
  /**
   * A fetch whose response body can be read as it arrives, for `requestStream`. React Native's own
   * fetch hands a body over only once all of it is in memory. Falls back to `fetch`.
   */
  streamingFetch?: (url: string, init: StreamInit) => Promise<Response>;
  onExchange?: (exchange: Exchange) => void;
  /**
   * Called whenever any request finds the session gone, before the SIGNED_OUT error is thrown.
   * The app uses it to clear the session store from one place, so a 401 on any screen signs out.
   * Requests that opt out with `signedOutOn401: false` (sign-in, sign-up) never reach it.
   */
  onSignedOut?: () => void;
};

export type StreamInit = { method: 'GET'; headers: Record<string, string>; credentials: 'include'; redirect: 'manual'; signal: AbortSignal };

export type ApiClient = ReturnType<typeof createApiClient>;

// Origin only: https, a host, an optional port, no credentials, path, query or fragment (same rules as APIClient.init).
const BASE_URL = /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/?$/;

export function normalizeBaseUrl(raw: string): string {
  const value = raw.trim();
  if (!BASE_URL.test(value)) throw new ApiError({ status: 0, code: 'INSECURE_URL', message: messages.insecureUrl });
  return value.replace(/\/$/, '');
}

type ServerError = { error?: unknown; code?: unknown; warnings?: unknown; email?: unknown; verificationProof?: unknown };

export function createApiClient(options: ApiClientOptions) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function request<T>(path: string, { method = 'GET', body, signedOutOn401 = true, timeoutMs = 60_000 }: RequestOptions = {}): Promise<T> {
    // A path is always appended to the validated origin, so it can never point at another host.
    if (!path.startsWith('/api/') || /[\\\s]/.test(path)) {
      throw new ApiError({ status: 0, code: 'INSECURE_URL', message: messages.insecureUrl });
    }
    const url = baseUrl + path;
    const headers: Record<string, string> = { Accept: 'application/json' };
    const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
    if (body !== undefined && !multipart) headers['Content-Type'] = 'application/json';

    // Serialised once, so the string logged below is the exact one handed to fetch.
    const serializedBody = body === undefined || multipart ? undefined : JSON.stringify(body);

    // Development builds only, and never under Jest, where it is noise rather than diagnostics.
    if (__DEV__ && process.env.NODE_ENV !== 'test') {
      // The bytes actually leaving the phone, in the Metro terminal. Redacted from the SAME string
      // that fetch receives, so what is printed still reflects the real serialisation (a `+` that
      // survived, a field name that did not) rather than a second, possibly divergent, stringify.
      const logged = serializedBody === undefined || path.startsWith('/api/listen') || path.startsWith('/api/execute-email') ? '' : ` ${redactSecrets(serializedBody)}`;
      console.log(`[api] -> ${method} ${url}${logged}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    let response: Response;
    let text: string;
    try {
      response = await doFetch(url, {
        method,
        headers,
        body: multipart ? body : serializedBody,
        credentials: 'include',
        // API routes never redirect. React Native's iOS networking may still follow redirects, so the
        // response URL is checked below as well.
        redirect: 'manual',
        signal: controller.signal,
      });
      text = await response.text();
    } catch (cause) {
      options.onExchange?.({ method, path, status: null, setCookieVisible: false, bodyText: '', durationMs: Date.now() - started, error: String(cause) });
      throw new ApiError({ status: 0, code: 'NETWORK', message: messages.network });
    } finally {
      clearTimeout(timer);
    }

    options.onExchange?.({
      method,
      path,
      status: response.status,
      setCookieVisible: response.headers.get('set-cookie') !== null,
      bodyText: path.startsWith('/api/execute-email') || path.startsWith('/api/listen') ? '' : text,
      durationMs: Date.now() - started,
    });

    if (signedOutOn401 && (response.status === 401 || isLoginRedirect(response, baseUrl))) {
      options.onSignedOut?.();
      throw new ApiError({ status: 401, code: 'SIGNED_OUT', message: messages.signedOut });
    }

    if (response.status < 200 || response.status >= 300) {
      const payload = parseJson<ServerError>(text);
      if (payload && typeof payload.error === 'string' && payload.error.length > 0) {
        if (payload.code === 'SCHEDULE_WARNING' && isStringArray(payload.warnings)) {
          throw new ApiError({ status: response.status, code: 'SCHEDULE_WARNING', message: payload.warnings.join('\n\n'), warnings: payload.warnings });
        }
        const voiceLimit = voiceLimitError(response.status, payload);
        if (voiceLimit) throw voiceLimit;
        if (payload.code === 'EMAIL_NOT_VERIFIED') {
          throw new ApiError({
            status: response.status,
            code: 'EMAIL_NOT_VERIFIED',
            message: payload.error,
            verificationProof: typeof payload.verificationProof === 'string' ? payload.verificationProof : undefined,
            email: typeof payload.email === 'string' ? payload.email : undefined,
          });
        }
        throw new ApiError({ status: response.status, message: payload.error });
      }
      throw new ApiError({ status: response.status, message: messages.response(response.status) });
    }

    if (response.redirected) {
      // A redirect we could not stop that did not land on /login: the body is not the API response.
      throw new ApiError({ status: response.status, code: 'INVALID_RESPONSE', message: messages.invalidResponse });
    }

    const data = parseJson<T>(text);
    if (data === undefined) throw new ApiError({ status: response.status, code: 'INVALID_RESPONSE', message: messages.invalidResponse });
    return data;
  }

  /**
   * A GET whose body is bytes rather than JSON, for `GET /api/moments/{id}/card` — the one route that
   * answers with the image itself. Resolves to base64 and the served type, or `null` for the 404 the
   * route uses to mean "no card saved". Errors travel as JSON there, so they still go through the
   * shared decoding below.
   */
  async function requestBytes(path: string, { timeoutMs = 60_000 }: { timeoutMs?: number } = {}): Promise<{ base64: string; mime: string } | null> {
    if (!path.startsWith('/api/') || /[\\\s]/.test(path)) {
      throw new ApiError({ status: 0, code: 'INSECURE_URL', message: messages.insecureUrl });
    }
    const url = baseUrl + path;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    let response: Response;
    let bytes: ArrayBuffer;
    try {
      response = await doFetch(url, { method: 'GET', headers: { Accept: path.startsWith('/api/listen/daily?') ? 'audio/wav' : path.startsWith('/api/listen?') ? 'audio/mpeg' : 'image/jpeg, image/png' }, credentials: 'include', redirect: 'manual', signal: controller.signal });
      // A 404 is "no card", not a failure, and its body is JSON — read it as text either way.
      bytes = response.ok ? await response.arrayBuffer() : new ArrayBuffer(0);
    } catch (cause) {
      options.onExchange?.({ method: 'GET', path, status: null, setCookieVisible: false, bodyText: '', durationMs: Date.now() - started, error: String(cause) });
      throw new ApiError({ status: 0, code: 'NETWORK', message: messages.network });
    } finally {
      clearTimeout(timer);
    }
    options.onExchange?.({ method: 'GET', path, status: response.status, setCookieVisible: false, bodyText: '', durationMs: Date.now() - started });
    if (response.status === 401 || isLoginRedirect(response, baseUrl)) {
      options.onSignedOut?.();
      throw new ApiError({ status: 401, code: 'SIGNED_OUT', message: messages.signedOut });
    }
    if (response.status === 404) return null;
    if (!response.ok) throw new ApiError({ status: response.status, message: messages.response(response.status) });
    return { base64: bytesToBase64(new Uint8Array(bytes)), mime: response.headers.get('content-type') ?? 'image/jpeg' };
  }

  /**
   * A GET whose body goes to `write` piece by piece as it arrives, so a long recording is never held in
   * memory. Same session, limits and errors as `requestBytes`. Resolves to `false`, with nothing
   * written, for a 404 or for a body whose type does not start with `type`.
   *
   * `timeoutMs` covers the whole download. A failed `write` stops it and is thrown as it is.
   */
  async function requestStream(
    path: string,
    write: (bytes: Uint8Array) => void,
    { accept, type, signal, timeoutMs = 60_000 }: { accept: string; type: string; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<boolean> {
    if (!path.startsWith('/api/') || /[\\\s]/.test(path)) {
      throw new ApiError({ status: 0, code: 'INSECURE_URL', message: messages.insecureUrl });
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort);
    const timer = setTimeout(abort, timeoutMs);
    const started = Date.now();
    const report = (status: number | null, error?: string) =>
      options.onExchange?.({ method: 'GET', path, status, setCookieVisible: false, bodyText: '', durationMs: Date.now() - started, ...(error === undefined ? {} : { error }) });
    const network = (cause: unknown) => {
      report(null, String(cause));
      return new ApiError({ status: 0, code: 'NETWORK', message: messages.network });
    };
    try {
      let response: Response;
      try {
        response = await (options.streamingFetch ?? doFetch)(baseUrl + path, { method: 'GET', headers: { Accept: accept }, credentials: 'include', redirect: 'manual', signal: controller.signal });
      } catch (cause) {
        throw network(cause);
      }
      const refuse = () => {
        abort(); // The body is not wanted: stop receiving it.
        report(response.status);
      };
      if (response.status === 401 || isLoginRedirect(response, baseUrl)) {
        refuse();
        options.onSignedOut?.();
        throw new ApiError({ status: 401, code: 'SIGNED_OUT', message: messages.signedOut });
      }
      if (response.status === 404) {
        refuse();
        return false;
      }
      if (response.status < 200 || response.status >= 300) {
        refuse();
        throw new ApiError({ status: response.status, message: messages.response(response.status) });
      }
      if (!(response.headers.get('content-type') ?? '').startsWith(type)) {
        refuse();
        return false;
      }
      const reader = response.body?.getReader();
      if (!reader) throw network('no readable body');
      for (;;) {
        let part: Awaited<ReturnType<typeof reader.read>>;
        try {
          part = await reader.read();
        } catch (cause) {
          throw network(cause);
        }
        // A stream may end quietly when it is cancelled: what arrived so far is not the whole body.
        if (controller.signal.aborted) throw network('aborted');
        if (part.done) break;
        try {
          write(part.value);
        } catch (cause) {
          refuse();
          throw cause;
        }
      }
      report(response.status);
      return true;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }

  return {
    baseUrl,
    request,
    requestBytes,
    requestStream,
    get: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...options, method: 'GET' }),
    post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...options, method: 'POST', body }),
    put: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...options, method: 'PUT', body }),
    patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...options, method: 'PATCH', body }),
    del: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...options, method: 'DELETE' }),
  };
}

/**
 * Older deployments redirect expired sessions to /login. Recognise that without following it:
 * a 3xx whose Location is /login on the same origin, a browser opaque redirect (Location hidden),
 * or a followed redirect whose final URL is /login on the same origin.
 */
function isLoginRedirect(response: Response, origin: string): boolean {
  if (response.type === 'opaqueredirect') return true;
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location');
    return location !== null && sameOriginPath(location, origin) === '/login';
  }
  return response.redirected && sameOriginPath(response.url, origin) === '/login';
}

function sameOriginPath(location: string, origin: string): string | null {
  let path: string;
  if (location.startsWith(origin + '/')) path = location.slice(origin.length);
  else if (location.startsWith('/') && !location.startsWith('//')) path = location;
  else return null;
  return path.split(/[?#]/)[0];
}

/**
 * Credential-bearing fields, blanked before a request body reaches the console. Covers every auth
 * route: passwords (login, register, password-reset/confirm), the six-digit verify and reset codes,
 * and the Sign in with Apple authorization code and raw nonce.
 */
/** The value of any secret-bearing key, including one containing escaped quotes. */
const SECRET_VALUE = /"(password|newPassword|code|token|authorizationCode|rawNonce|verificationProof|turnstileToken)":"(?:[^"\\]|\\.)*"/g;

/** Replace the value of any secret-bearing key in a serialised JSON body with `"***"`. */
export function redactSecrets(serialized: string): string {
  return serialized.replace(SECRET_VALUE, '"$1":"***"');
}

/** Standard base64, in 8 KB chunks so a megabyte-sized card does not blow the argument limit. */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

function parseJson<T>(text: string): T | undefined {
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
