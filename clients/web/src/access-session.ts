import { isRecord } from "./api-validation";

const environment = import.meta.env ?? {};
const LOGIN_ATTEMPT_KEY = "deye-access-login-at";
const LOGIN_RETRY_MS = 15_000;
const PAGE_TOKEN = String(performance.timeOrigin);

const SIGN_IN_MESSAGE = "Sign-in is required. Reload the page to continue.";

interface AccessResponse {
  type: ResponseType;
  status: number;
  url: string;
  headers: { get(name: string): string | null };
}

interface LoginAttempt {
  page: string;
  at: number;
}

function isApiError(payload: unknown): boolean {
  return isRecord(payload) && payload.ok === false && isRecord(payload.error);
}

function isAccessRequired(payload: unknown): boolean {
  if (!isRecord(payload) || payload.ok !== false || !isRecord(payload.error)) {
    return false;
  }
  return payload.error.code === "ACCESS_REQUIRED";
}

function isAccessLoginUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname.endsWith(".cloudflareaccess.com") ||
      parsed.pathname.startsWith("/cdn-cgi/access/login")
    );
  } catch {
    return false;
  }
}

// Access returns 401 for AJAX with an expired session, or an HTML login page when
// that header is ignored. A top-level reload is what prompts the login screen.
export function invalidAccessSession(
  response: AccessResponse,
  payload: unknown,
  parsed: boolean,
): boolean {
  if (response.type === "opaqueredirect" || isAccessLoginUrl(response.url)) {
    return true;
  }
  if (isAccessRequired(payload)) {
    return true;
  }
  if (response.status === 401 && !isApiError(payload)) {
    return true;
  }
  if (parsed) {
    return false;
  }
  const contentType = (response.headers.get("Content-Type") ?? "").toLowerCase();
  return contentType.includes("text/html") && (response.status === 200 || response.status === 403);
}

export function accessFetchInit(init: RequestInit = {}): RequestInit {
  const headers = new Headers(init.headers);
  if (environment.DEV === true) {
    return { ...init, headers, cache: "no-store" };
  }
  // Ask Access for 401 instead of redirecting this subrequest to an HTML login page.
  headers.set("X-Requested-With", "XMLHttpRequest");
  return { ...init, headers, cache: "no-store", redirect: "manual" };
}

function readLoginAttempt(): LoginAttempt | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(LOGIN_ATTEMPT_KEY);
    if (raw === null) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || typeof parsed.page !== "string" || typeof parsed.at !== "number") {
      return null;
    }
    return { page: parsed.page, at: parsed.at };
  } catch {
    return null;
  }
}

function rememberLoginAttempt(): void {
  try {
    window.sessionStorage.setItem(
      LOGIN_ATTEMPT_KEY,
      JSON.stringify({ page: PAGE_TOKEN, at: Date.now() }),
    );
  } catch {
    // Navigation still works if storage is blocked.
  }
}

export function shouldForceAccessLogin(
  response: AccessResponse,
  payload: unknown,
  parsed: boolean,
): boolean {
  return environment.DEV !== true && invalidAccessSession(response, payload, parsed);
}

// Resolves only by leaving the page. A second call on this page waits for that
// navigation; a reload that is still signed out surfaces a short message instead
// of looping.
export function forceAccessLogin(): Promise<never> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error(SIGN_IN_MESSAGE));
  }
  const attempt = readLoginAttempt();
  if (attempt?.page === PAGE_TOKEN) {
    return new Promise(() => {});
  }
  if (attempt !== null && Date.now() - attempt.at < LOGIN_RETRY_MS) {
    return Promise.reject(new Error(SIGN_IN_MESSAGE));
  }
  rememberLoginAttempt();
  window.location.reload();
  return new Promise(() => {});
}
