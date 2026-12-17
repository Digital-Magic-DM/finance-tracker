import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createFinTrackerMcpServer } from './server.js';
import { getFirestoreDb, getFirebaseAuth } from './firebase.js';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

const ALLOWED_CORS_ORIGINS = new Set<string>([
  'https://dmfintracker.web.app',
  'https://dmfintracker.firebaseapp.com',
  'https://dm-finance-tracker.web.app',
  'https://dm-finance-tracker.firebaseapp.com',
  'https://claude.ai',
  'https://claude.com',
  'https://chatgpt.com',
  ...(process.env.FINTRACKER_APP_URL ? [process.env.FINTRACKER_APP_URL] : []),
  ...(process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : []),
]);

function isAllowedCorsOrigin(origin: string): boolean {
  if (ALLOWED_CORS_ORIGINS.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function safeDecodeURIComponent(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function createRateLimiter(options: { windowMs: number; max: number }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (hits.size > 5000) {
      for (const [k, v] of hits) {
        if (v.resetAt <= now) hits.delete(k);
      }
    }
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const current = hits.get(ip);
    if (!current || current.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    if (current.count >= options.max) {
      res.status(429).json({
        error: 'too_many_requests',
        error_description: 'Rate limit exceeded. Please try again later.',
      });
      return;
    }
    current.count += 1;
    next();
  };
}

const oauthRateLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 60 });
const mcpRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 180 });
const apiProxyRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 120 });

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || isAllowedCorsOrigin(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
    exposedHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Content-Type', 'Authorization'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'Accept', 'X-Requested-With'],
  })
);
app.use(express.json({ limit: '512kb' }));
app.use(express.urlencoded({ extended: true, limit: '256kb' }));

export interface AuthenticatedUser {
  uid: string;
  email?: string;
  displayName?: string;
  authType: 'personal_key' | 'oauth_token' | 'firebase_id_token' | 'master_token';
}

declare global {
  namespace Express {
    interface Request {
      authenticatedUser?: AuthenticatedUser;
    }
  }
}

interface SessionContext {
  transport: SSEServerTransport | StreamableHTTPServerTransport;
  uid: string;
  email?: string;
  type: 'sse' | 'streamable';
}

// Map of active client sessions (both SSE and Streamable HTTP)
const activeTransports = new Map<string, SessionContext>();

// ==========================================
// OAuth 2.0 / 2.1 Storage & Session Maps
// ==========================================
interface OAuthClient {
  clientId: string;
  clientSecret: string;
  clientName: string;
  redirectUris: string[];
}

interface OAuthAuthCode {
  clientId: string;
  redirectUri: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  uid: string;
  email?: string;
  displayName?: string;
  expiresAt: number;
}

interface OAuthAccessToken {
  uid: string;
  email?: string;
  displayName?: string;
  expiresAt: number;
  createdAtMs: number;
  revoked?: boolean;
}

interface OAuthRefreshToken {
  uid: string;
  email?: string;
  displayName?: string;
  clientId?: string;
  expiresAt: number;
  createdAtMs: number;
  revoked?: boolean;
}

const MAX_OAUTH_CLIENTS = 1000;
const MAX_OAUTH_CODES = 1000;
const MAX_OAUTH_TOKENS = 5000;

const oauthClients = new Map<string, OAuthClient>();
const oauthAuthCodes = new Map<string, OAuthAuthCode>();
const oauthAccessTokens = new Map<string, OAuthAccessToken>();
const oauthRefreshTokens = new Map<string, OAuthRefreshToken>();

function pruneMapBySize<K, V>(map: Map<K, V>, max: number, isExpired?: (val: V) => boolean): void {
  if (isExpired) {
    for (const [k, v] of map) {
      if (isExpired(v)) map.delete(k);
    }
  }
  while (map.size > max) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

async function isUserMcpRevokedAfter(uid: string, tokenCreatedAtMs: number): Promise<boolean> {
  try {
    const db = getFirestoreDb();
    const authDoc = await db.doc(`users/${uid}/security/mcp_auth`).get();
    if (!authDoc.exists) return false;
    const data = authDoc.data();
    if (data?.status === 'revoked' && data?.revokedAt) {
      const revokedMs = Date.parse(String(data.revokedAt));
      if (!Number.isNaN(revokedMs) && revokedMs >= tokenCreatedAtMs) {
        return true;
      }
    }
  } catch {
    // Ignore transient Firestore metadata lookup error
  }
  return false;
}

/**
 * Direct Token Verification Helper:
 * Validates personal AI keys (ft_mcp_...), OAuth tokens (ft_oauth_...), or master secret.
 */
async function verifyTokenDirectly(providedToken: string): Promise<AuthenticatedUser | null> {
  // 1. Check OAuth access token (ft_oauth_<64_hex>)
  if (/^ft_oauth_[a-f0-9]{64}$/.test(providedToken)) {
    const cached = oauthAccessTokens.get(providedToken);
    if (cached && !cached.revoked && cached.expiresAt > Date.now()) {
      if (await isUserMcpRevokedAfter(cached.uid, cached.createdAtMs)) {
        oauthAccessTokens.delete(providedToken);
        return null;
      }
      return {
        uid: cached.uid,
        email: cached.email,
        displayName: cached.displayName,
        authType: 'oauth_token',
      };
    }

    try {
      const db = getFirestoreDb();
      const tokenDoc = await db.doc(`system/mcp_oauth_tokens/tokens/${providedToken}`).get();
      if (tokenDoc.exists) {
        const data = tokenDoc.data();
        const createdAtMs = typeof data?.createdAtMs === 'number'
          ? data.createdAtMs
          : (Date.parse(String(data?.createdAt || '')) || 0);
        if (data && !data.revoked && data.expiresAt > Date.now()) {
          if (await isUserMcpRevokedAfter(data.uid, createdAtMs)) {
            return null;
          }
          pruneMapBySize(oauthAccessTokens, MAX_OAUTH_TOKENS, (v) => v.expiresAt < Date.now() || Boolean(v.revoked));
          oauthAccessTokens.set(providedToken, {
            uid: data.uid,
            email: data.email,
            displayName: data.displayName,
            expiresAt: data.expiresAt,
            createdAtMs,
          });
          return {
            uid: data.uid,
            email: data.email,
            displayName: data.displayName,
            authType: 'oauth_token',
          };
        }
      }
    } catch (err) {
      console.warn('[MCP Auth] Error verifying OAuth token from Firestore:', err);
    }
  }

  // 2. Check Personal MCP Key format (ft_mcp_<uid>_<secret>)
  if (providedToken.startsWith('ft_mcp_')) {
    const match = providedToken.match(/^ft_mcp_([A-Za-z0-9_-]+)_[A-Za-z0-9]+$/);
    if (match) {
      const userUid = match[1];
      try {
        const db = getFirestoreDb();
        const authDoc = await db.doc(`users/${userUid}/security/mcp_auth`).get();

        if (authDoc.exists) {
          const data = authDoc.data();
          if (data && data.status === 'active' && typeof data.token === 'string' && timingSafeEqualStr(data.token, providedToken)) {
            authDoc.ref.update({ lastUsedAt: new Date().toISOString() }).catch(() => {});
            return {
              uid: userUid,
              email: data.userEmail || undefined,
              displayName: data.displayName || undefined,
              authType: 'personal_key',
            };
          }
        }
      } catch (err: any) {
        console.error('[MCP Auth] Error verifying personal key against Firestore:', err);
      }
    }
  }

  // 3. Fallback: Master Admin Secret Token (FINTRACKER_AUTH_TOKEN)
  const masterToken = process.env.FINTRACKER_AUTH_TOKEN;
  if (masterToken && timingSafeEqualStr(providedToken, masterToken)) {
    const defaultUid = process.env.DEFAULT_USER_UID;
    if (!defaultUid) {
      console.warn('[MCP Auth] Master token rejected: DEFAULT_USER_UID must be explicitly set to bind admin sessions safely.');
      return null;
    }
    return {
      uid: defaultUid,
      authType: 'master_token',
    };
  }

  return null;
}

/**
 * Multi-Tenant Authentication Middleware:
 * Supports:
 * 1. OAuth Access Token: ft_oauth_... (Minted via Claude OAuth flow)
 * 2. Personal User MCP Key: ft_mcp_<uid>_<secret> (Validated against Firestore users/<uid>/security/mcp_auth)
 * 3. Firebase ID Token: Bearer eyJ... (Cryptographically verified via Firebase Admin Auth)
 * 4. Master Token: FINTRACKER_AUTH_TOKEN (Admin/testing fallback)
 */
async function authMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  // Allow pre-flight CORS OPTIONS requests
  if (req.method === 'OPTIONS') {
    return next();
  }

  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;
  const queryToken = ((req.query.token as string) || (req.query.apiKey as string))?.trim();

  const providedToken = bearerToken || queryToken;

  if (!providedToken) {
    const baseUrl = getBaseUrl(req);
    res.setHeader(
      'WWW-Authenticate',
      `Bearer realm="FinTracker", error="unauthorized", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`
    );
    res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing authentication token. Provide your personal FinTracker AI Key or connect via OAuth.',
      loginUrl: 'https://dmfintracker.web.app/login?redirect=/app/settings?tab=mcp',
    });
    return;
  }

  // 1. Verify via Direct Token Checker
  const user = await verifyTokenDirectly(providedToken);
  if (user) {
    req.authenticatedUser = user;
    return next();
  }

  // 2. Check Firebase ID Token (JWT format)
  if (providedToken.startsWith('ey') && providedToken.split('.').length === 3) {
    try {
      const auth = getFirebaseAuth();
      const decoded = await auth.verifyIdToken(providedToken, true);
      req.authenticatedUser = {
        uid: decoded.uid,
        email: decoded.email || undefined,
        authType: 'firebase_id_token',
      };
      return next();
    } catch (jwtErr: any) {
      console.warn('[MCP Auth] Firebase ID Token verification failed:', jwtErr.message);
    }
  }

  const baseUrl = getBaseUrl(req);
  res.setHeader(
    'WWW-Authenticate',
    `Bearer realm="FinTracker", error="invalid_token", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`
  );
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  res.status(401).json({
    error: 'Unauthorized',
    message: 'Invalid authentication credentials. Visit FinTracker to generate or reset your personal AI key.',
    loginUrl: 'https://dmfintracker.web.app/login?redirect=/app/settings?tab=mcp',
  });
}

// ==========================================
// OAuth 2.0 / 2.1 RFC 8414 & RFC 7591 Endpoints
// Enables 1-Click "Connect" in Claude.ai Custom Connectors
// ==========================================

function getBaseUrl(req: Request): string {
  if (process.env.MCP_PUBLIC_URL) {
    return process.env.MCP_PUBLIC_URL.replace(/\/+$/, '');
  }
  const rawHost = req.get('host') || 'finance-tracker-vczn.onrender.com';
  const publicHost = process.env.PUBLIC_HOST;
  const isTrustedHost =
    /^(?:finance-tracker-vczn\.onrender\.com|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)$/.test(rawHost) ||
    (publicHost !== undefined && rawHost === publicHost);
  const host = isTrustedHost ? rawHost : 'finance-tracker-vczn.onrender.com';
  const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
  const protocol = !isLocal && (req.protocol === 'https' || req.get('x-forwarded-proto') === 'https') ? 'https' : 'http';
  return `${protocol}://${host}`;
}

const KNOWN_REDIRECT_ALLOWLIST = new Set<string>([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
]);

function isSafeRedirectScheme(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function validateRedirectUri(uri: string, clientId?: string): Promise<boolean> {
  if (!uri || !isSafeRedirectScheme(uri)) return false;
  if (KNOWN_REDIRECT_ALLOWLIST.has(uri)) return true;

  try {
    const parsed = new URL(uri);
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return true;
    }
  } catch {
    return false;
  }

  if (clientId && /^ft_client_[a-f0-9]{32}$/.test(clientId)) {
    let client = oauthClients.get(clientId);
    if (!client) {
      try {
        const db = getFirestoreDb();
        const docSnap = await db.doc(`system/mcp_oauth_tokens/clients/${clientId}`).get();
        if (docSnap.exists) {
          client = docSnap.data() as OAuthClient;
          oauthClients.set(clientId, client);
        }
      } catch {
        // ignore
      }
    }
    if (client && Array.isArray(client.redirectUris) && client.redirectUris.includes(uri)) {
      return true;
    }
  }

  return false;
}

app.get(['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'], (req: Request, res: Response) => {
  const baseUrl = getBaseUrl(req);
  res.json({
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/oauth/authorize`,
    token_endpoint: `${baseUrl}/oauth/token`,
    registration_endpoint: `${baseUrl}/oauth/register`,
    revocation_endpoint: `${baseUrl}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['read', 'write'],
  });
});

app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/*'], (req: Request, res: Response) => {
  const baseUrl = getBaseUrl(req);
  const rawPath = req.params[0] ? `/${req.params[0]}` : '';
  const resource = rawPath ? `${baseUrl}${rawPath}` : `${baseUrl}/mcp`;
  res.json({
    resource,
    authorization_servers: [baseUrl],
    scopes_supported: ['read', 'write'],
  });
});

/**
 * Dynamic Client Registration (RFC 7591)
 * Claude dynamically registers itself with FinTracker upon connecting.
 */
app.post(['/register', '/oauth/register'], oauthRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { client_name, redirect_uris, grant_types, response_types } = body;

    let registeredUris: string[] = ['https://claude.ai/api/mcp/auth_callback'];
    if (Array.isArray(redirect_uris) && redirect_uris.length > 0) {
      const validUris = redirect_uris.filter((u): u is string => typeof u === 'string' && isSafeRedirectScheme(u));
      if (validUris.length !== redirect_uris.length || validUris.length > 10) {
        res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'One or more redirect URIs are invalid or unsupported.' });
        return;
      }
      registeredUris = validUris;
    }

    const clientId = 'ft_client_' + crypto.randomBytes(16).toString('hex');
    const clientSecret = crypto.randomBytes(32).toString('hex');

    const clientData: OAuthClient = {
      clientId,
      clientSecret,
      clientName: typeof client_name === 'string' ? client_name.slice(0, 120) : 'Claude Custom Connector',
      redirectUris: registeredUris,
    };

    pruneMapBySize(oauthClients, MAX_OAUTH_CLIENTS);
    oauthClients.set(clientId, clientData);

    try {
      const db = getFirestoreDb();
      await db.doc(`system/mcp_oauth_tokens/clients/${clientId}`).set({
        ...clientData,
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('[OAuth] Could not persist client to Firestore:', err);
    }

    res.status(201).json({
      client_id: clientId,
      client_secret: clientSecret,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_secret_expires_at: 0,
      redirect_uris: registeredUris,
      grant_types: Array.isArray(grant_types) ? grant_types : ['authorization_code', 'refresh_token'],
      response_types: Array.isArray(response_types) ? response_types : ['code'],
      token_endpoint_auth_method: 'none',
    });
  } catch (err) {
    console.error('[OAuth] Registration error:', err);
    res.status(400).json({ error: 'invalid_client_metadata' });
  }
});

/**
 * OAuth Authorization Consent Endpoint
 * Redirects interactive browsers to FinTracker SSO Authorization Portal.
 */
app.get(['/authorize', '/oauth/authorize'], oauthRateLimiter, async (req: Request, res: Response) => {
  try {
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id : '';
    const redirectUri = typeof req.query.redirect_uri === 'string'
      ? req.query.redirect_uri
      : 'https://claude.ai/api/mcp/auth_callback';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const codeChallenge = typeof req.query.code_challenge === 'string' ? req.query.code_challenge : '';
    const codeChallengeMethod = typeof req.query.code_challenge_method === 'string'
      ? req.query.code_challenge_method
      : '';

    const isRedirectValid = await validateRedirectUri(redirectUri, clientId);
    if (!isRedirectValid) {
      res.status(400).json({ error: 'invalid_request', error_description: 'Untrusted or invalid redirect_uri' });
      return;
    }

    const appBaseUrl = (process.env.FINTRACKER_APP_URL || 'https://dmfintracker.web.app').replace(/\/+$/, '');
    const authUrl = new URL(`${appBaseUrl}/mcp-authorize`);
    if (clientId) authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    if (state) authUrl.searchParams.set('state', state);
    if (codeChallenge) authUrl.searchParams.set('code_challenge', codeChallenge);
    if (codeChallengeMethod) authUrl.searchParams.set('code_challenge_method', codeChallengeMethod);
    authUrl.searchParams.set('server', getBaseUrl(req));

    return res.redirect(authUrl.toString());
  } catch (err) {
    console.error('[OAuth] Authorize GET error:', err);
    return res.status(400).json({ error: 'invalid_request' });
  }
});

/**
 * Authenticated SSO Authorization Exchange:
 * Called by FinTracker Angular SSO portal with Firebase ID Token in Authorization header,
 * avoiding leaking permanent MCP keys in URL query parameters.
 */
app.post('/oauth/authorize-exchange', oauthRateLimiter, async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    const idToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'unauthorized', error_description: 'Missing Firebase ID token' });
      return;
    }

    const auth = getFirebaseAuth();
    const decoded = await auth.verifyIdToken(idToken, true);

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const clientId = typeof body.client_id === 'string' ? body.client_id : '';
    const redirectUri = typeof body.redirect_uri === 'string'
      ? body.redirect_uri
      : 'https://claude.ai/api/mcp/auth_callback';
    const state = typeof body.state === 'string' ? body.state : '';
    const codeChallenge = typeof body.code_challenge === 'string' ? body.code_challenge : '';
    const codeChallengeMethod = typeof body.code_challenge_method === 'string' ? body.code_challenge_method : '';

    if (!(await validateRedirectUri(redirectUri, clientId))) {
      res.status(400).json({ error: 'invalid_request', error_description: 'Untrusted or invalid redirect_uri' });
      return;
    }

    const code = 'ft_code_' + crypto.randomBytes(16).toString('hex');
    pruneMapBySize(oauthAuthCodes, MAX_OAUTH_CODES, (c) => c.expiresAt < Date.now());
    oauthAuthCodes.set(code, {
      clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      uid: decoded.uid,
      email: decoded.email || undefined,
      displayName: (decoded as any).name || undefined,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    const target = new URL(redirectUri);
    target.searchParams.set('code', code);
    if (state) target.searchParams.set('state', state);

    res.json({ redirectTo: target.toString() });
  } catch (err) {
    console.error('[OAuth] Authorize exchange error:', err);
    res.status(401).json({ error: 'unauthorized', error_description: 'Invalid Firebase ID token' });
  }
});
/**
 * Optional Manual Key Fallback (for CLI or headless environments)
 */
app.get('/oauth/manual-authorize', oauthRateLimiter, async (req: Request, res: Response) => {
  const clientId = typeof req.query.client_id === 'string' ? req.query.client_id : '';
  const redirectUri = typeof req.query.redirect_uri === 'string'
    ? req.query.redirect_uri
    : 'https://claude.ai/api/mcp/auth_callback';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const codeChallenge = typeof req.query.code_challenge === 'string' ? req.query.code_challenge : '';
  const codeChallengeMethod = typeof req.query.code_challenge_method === 'string'
    ? req.query.code_challenge_method
    : '';

  if (!(await validateRedirectUri(redirectUri, clientId))) {
    res.status(400).send('Untrusted or invalid redirect_uri.');
    return;
  }

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connect FinTracker to Claude</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0d1117;
      color: #c9d1d9;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      padding: 16px;
    }
    .card {
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 12px;
      max-width: 460px;
      width: 100%;
      padding: 32px;
      box-shadow: 0 12px 32px rgba(0,0,0,0.4);
    }
    .badge {
      display: inline-block;
      background: rgba(56, 189, 248, 0.15);
      color: #38bdf8;
      border: 1px solid rgba(56, 189, 248, 0.3);
      padding: 4px 10px;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 16px;
    }
    h1 { font-size: 20px; font-weight: 700; color: #fff; margin: 0 0 8px; }
    p { font-size: 14px; line-height: 1.5; color: #8b949e; margin: 0 0 24px; }
    label { display: block; font-size: 13px; font-weight: 600; color: #e6edf3; margin-bottom: 8px; }
    input[type="text"] {
      width: 100%;
      background: #0d1117;
      border: 1px solid #30363d;
      border-radius: 8px;
      padding: 12px 14px;
      color: #fff;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 13px;
      margin-bottom: 20px;
      outline: none;
    }
    input[type="text"]:focus { border-color: #38bdf8; }
    button {
      width: 100%;
      background: linear-gradient(135deg, #10b981 0%, #059669 100%);
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 13px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
      transition: opacity 0.2s;
    }
    button:hover { opacity: 0.95; }
    .hint {
      margin-top: 20px;
      font-size: 12px;
      color: #8b949e;
      text-align: center;
      line-height: 1.4;
    }
    .hint a { color: #38bdf8; text-decoration: none; }
    .hint a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Model Context Protocol</div>
    <h1>Authorize Claude Connection</h1>
    <p>Connect Claude securely to your FinTracker account to query balances, log expenses, and analyze spending habits.</p>
    <form method="POST" action="/oauth/authorize-submit">
      <input type="hidden" name="client_id" value="${escapeHtmlAttr(encodeURIComponent(clientId))}">
      <input type="hidden" name="redirect_uri" value="${escapeHtmlAttr(encodeURIComponent(redirectUri))}">
      <input type="hidden" name="state" value="${escapeHtmlAttr(encodeURIComponent(state))}">
      <input type="hidden" name="code_challenge" value="${escapeHtmlAttr(encodeURIComponent(codeChallenge))}">
      <input type="hidden" name="code_challenge_method" value="${escapeHtmlAttr(encodeURIComponent(codeChallengeMethod))}">
      <label for="apiKey">Personal FinTracker AI Key</label>
      <input type="text" id="apiKey" name="apiKey" placeholder="ft_mcp_..." required autofocus>
      <button type="submit">Authorize & Connect</button>
    </form>
    <div class="hint">
      Find or create your AI Key in your <a href="https://dmfintracker.web.app/login?redirect=/app/settings?tab=mcp" target="_blank">FinTracker Settings &rarr; AI & MCP</a>.
    </div>
  </div>
</body>
</html>`);
});

/**
 * Handle Authorization Form Submission
 */
app.post('/oauth/authorize-submit', oauthRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const clientId = safeDecodeURIComponent(body.client_id);
    const redirectUri = safeDecodeURIComponent(body.redirect_uri) || 'https://claude.ai/api/mcp/auth_callback';
    const state = safeDecodeURIComponent(body.state);
    const codeChallenge = safeDecodeURIComponent(body.code_challenge);
    const codeChallengeMethod = safeDecodeURIComponent(body.code_challenge_method);

    if (!(await validateRedirectUri(redirectUri, clientId))) {
      res.status(400).send('Invalid or untrusted redirect_uri.');
      return;
    }

    if (!apiKey) {
      res.status(400).send('Missing API key. Please go back and enter your key.');
      return;
    }

    const user = await verifyTokenDirectly(apiKey);
    if (!user) {
      res.status(401).send(`
        <!DOCTYPE html><html><body style="background:#0d1117;color:#fff;font-family:sans-serif;padding:32px;text-align:center;">
          <h2 style="color:#ef4444;">Invalid AI Key</h2>
          <p style="color:#8b949e;">The provided key does not exist or has been revoked.</p>
          <a href="javascript:history.back()" style="color:#38bdf8;">Go back and try again</a>
        </body></html>
      `);
      return;
    }

    const code = 'ft_code_' + crypto.randomBytes(16).toString('hex');
    pruneMapBySize(oauthAuthCodes, MAX_OAUTH_CODES, (c) => c.expiresAt < Date.now());
    oauthAuthCodes.set(code, {
      clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      uid: user.uid,
      email: user.email,
      displayName: user.displayName,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    const target = new URL(redirectUri);
    target.searchParams.set('code', code);
    if (state) target.searchParams.set('state', state);
    res.redirect(target.toString());
  } catch (err) {
    console.error('[OAuth] Authorize submit error:', err);
    res.status(400).send('Invalid OAuth authorization submission.');
  }
});

/**
 * Token Endpoint: Exchanges authorization code (with PKCE S256 & client binding) or refresh_token for an OAuth access token
 */
app.post(['/token', '/oauth/token'], oauthRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { grant_type, code, redirect_uri, client_id, client_secret, code_verifier, refresh_token } = body;

    if (grant_type === 'refresh_token') {
      const rt = typeof refresh_token === 'string' ? refresh_token.trim() : '';
      if (!/^ft_refresh_[a-f0-9]{64}$/.test(rt)) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid refresh token format' });
        return;
      }

      let storedRefresh = oauthRefreshTokens.get(rt);
      if (!storedRefresh) {
        try {
          const db = getFirestoreDb();
          const snap = await db.doc(`system/mcp_oauth_tokens/refresh/${rt}`).get();
          if (snap.exists) storedRefresh = snap.data() as OAuthRefreshToken;
        } catch {
          // ignore
        }
      }

      if (!storedRefresh || storedRefresh.revoked || storedRefresh.expiresAt < Date.now()) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid or expired refresh token' });
        return;
      }

      if (storedRefresh.clientId && client_id && storedRefresh.clientId !== client_id) {
        res.status(401).json({ error: 'invalid_client', error_description: 'Client mismatch' });
        return;
      }

      if (await isUserMcpRevokedAfter(storedRefresh.uid, storedRefresh.createdAtMs)) {
        oauthRefreshTokens.delete(rt);
        res.status(400).json({ error: 'invalid_grant', error_description: 'Token revoked' });
        return;
      }

      oauthRefreshTokens.delete(rt);

      const nowMs = Date.now();
      const newAccessToken = 'ft_oauth_' + crypto.randomBytes(32).toString('hex');
      const newRefreshToken = 'ft_refresh_' + crypto.randomBytes(32).toString('hex');
      const tokenRecord: OAuthAccessToken = {
        uid: storedRefresh.uid,
        email: storedRefresh.email,
        displayName: storedRefresh.displayName,
        expiresAt: nowMs + 30 * 86400 * 1000,
        createdAtMs: nowMs,
      };
      const refreshRecord: OAuthRefreshToken = {
        uid: storedRefresh.uid,
        email: storedRefresh.email,
        displayName: storedRefresh.displayName,
        clientId: storedRefresh.clientId,
        expiresAt: nowMs + 60 * 86400 * 1000,
        createdAtMs: nowMs,
      };

      pruneMapBySize(oauthAccessTokens, MAX_OAUTH_TOKENS);
      oauthAccessTokens.set(newAccessToken, tokenRecord);
      oauthRefreshTokens.set(newRefreshToken, refreshRecord);

      try {
        const db = getFirestoreDb();
        await Promise.all([
          db.doc(`system/mcp_oauth_tokens/refresh/${rt}`).delete().catch(() => {}),
          db.doc(`system/mcp_oauth_tokens/tokens/${newAccessToken}`).set({
            ...tokenRecord,
            createdAt: new Date(nowMs).toISOString(),
          }),
          db.doc(`system/mcp_oauth_tokens/refresh/${newRefreshToken}`).set({
            ...refreshRecord,
            createdAt: new Date(nowMs).toISOString(),
          }),
        ]);
      } catch (err) {
        console.warn('[OAuth] Could not rotate refresh token in Firestore:', err);
      }

      res.json({
        access_token: newAccessToken,
        token_type: 'Bearer',
        expires_in: 2592000,
        refresh_token: newRefreshToken,
      });
      return;
    }

    if (grant_type !== 'authorization_code') {
      res.status(400).json({ error: 'unsupported_grant_type', error_description: 'Unsupported grant_type' });
      return;
    }

    const authCode = typeof code === 'string' ? code.trim() : '';
    const authData = authCode ? oauthAuthCodes.get(authCode) : undefined;
    if (!authData || authData.expiresAt < Date.now()) {
      if (authCode) oauthAuthCodes.delete(authCode);
      res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid or expired authorization code' });
      return;
    }

    // Consume single-use code immediately before further checks
    oauthAuthCodes.delete(authCode);

    if (authData.clientId && client_id !== authData.clientId) {
      res.status(401).json({ error: 'invalid_client', error_description: 'client_id mismatch' });
      return;
    }

    if (authData.redirectUri && redirect_uri && redirect_uri !== authData.redirectUri) {
      res.status(400).json({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
      return;
    }

    if (authData.codeChallenge) {
      const verifier = typeof code_verifier === 'string' ? code_verifier : '';
      if (!verifier) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Missing PKCE code_verifier' });
        return;
      }
      const method = (authData.codeChallengeMethod || 'S256').toUpperCase();
      if (method !== 'S256') {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Unsupported code_challenge_method' });
        return;
      }
      const expectedChallenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      if (!timingSafeEqualStr(expectedChallenge, authData.codeChallenge)) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid PKCE code_verifier' });
        return;
      }
    }

    if (client_id && client_secret) {
      const client = oauthClients.get(String(client_id));
      if (client && !timingSafeEqualStr(String(client_secret), client.clientSecret)) {
        res.status(401).json({ error: 'invalid_client', error_description: 'Invalid client_secret' });
        return;
      }
    }

    const nowMs = Date.now();
    const accessToken = 'ft_oauth_' + crypto.randomBytes(32).toString('hex');
    const refreshToken = 'ft_refresh_' + crypto.randomBytes(32).toString('hex');

    const tokenRecord: OAuthAccessToken = {
      uid: authData.uid,
      email: authData.email,
      displayName: authData.displayName,
      expiresAt: nowMs + 30 * 86400 * 1000, // 30 days
      createdAtMs: nowMs,
    };

    const refreshRecord: OAuthRefreshToken = {
      uid: authData.uid,
      email: authData.email,
      displayName: authData.displayName,
      clientId: authData.clientId,
      expiresAt: nowMs + 60 * 86400 * 1000,
      createdAtMs: nowMs,
    };

    pruneMapBySize(oauthAccessTokens, MAX_OAUTH_TOKENS, (v) => v.expiresAt < Date.now() || Boolean(v.revoked));
    oauthAccessTokens.set(accessToken, tokenRecord);
    oauthRefreshTokens.set(refreshToken, refreshRecord);

    try {
      const db = getFirestoreDb();
      await Promise.all([
        db.doc(`system/mcp_oauth_tokens/tokens/${accessToken}`).set({
          ...tokenRecord,
          createdAt: new Date(nowMs).toISOString(),
        }),
        db.doc(`system/mcp_oauth_tokens/refresh/${refreshToken}`).set({
          ...refreshRecord,
          createdAt: new Date(nowMs).toISOString(),
        }),
      ]);
    } catch (err) {
      console.warn('[OAuth] Could not persist token to Firestore:', err);
    }

    res.json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 2592000,
      refresh_token: refreshToken,
    });
  } catch (err) {
    console.error('[OAuth] Token endpoint error:', err);
    res.status(400).json({ error: 'invalid_request' });
  }
});

/**
 * Token Revocation Endpoint (RFC 7009 style)
 */
app.post('/oauth/revoke', oauthRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const db = getFirestoreDb();
    if (/^ft_oauth_[a-f0-9]{64}$/.test(token)) {
      oauthAccessTokens.delete(token);
      await db.doc(`system/mcp_oauth_tokens/tokens/${token}`).delete().catch(() => {});
    } else if (/^ft_refresh_[a-f0-9]{64}$/.test(token)) {
      oauthRefreshTokens.delete(token);
      await db.doc(`system/mcp_oauth_tokens/refresh/${token}`).delete().catch(() => {});
    }
    res.status(200).json({ revoked: true });
  } catch {
    res.status(200).json({ revoked: true });
  }
});

/**
 * Diagnostic Verification API:
 * Allows user to verify if their token is valid and returns authenticated profile info.
 */
app.all('/api/verify-token', authMiddleware, (req: Request, res: Response) => {
  res.json({
    valid: true,
    authenticatedUser: req.authenticatedUser,
    message: `Authenticated successfully as ${req.authenticatedUser?.displayName || req.authenticatedUser?.email || req.authenticatedUser?.uid}`,
    timestamp: new Date().toISOString(),
  });
});

/**
 * Public Landing & Connect Portal (Serves HTML for human browsers, JSON for automated monitors)
 */
app.all('/', (req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }

  // If this is an MCP initialize request, message, or has token/session, route to MCP handler
  if (req.method === 'POST' || req.query.token || req.query.apiKey || req.headers['mcp-session-id'] || req.headers.authorization) {
    return next();
  }

  // Only redirect if specifically an interactive browser document navigation
  const isBrowserDoc = req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document';
  if (isBrowserDoc) {
    res.redirect('https://dmfintracker.web.app/login?redirect=/app/settings?tab=mcp');
    return;
  }

  res.json({
    status: 'healthy',
    service: 'fintracker-mcp-server',
    version: '1.0.0',
    transport: 'SSE & Streamable HTTP',
    multiUserAuth: 'enabled',
    oauth: 'enabled',
    endpoints: {
      health: 'GET /health',
      sse: 'ALL /sse',
      mcp: 'ALL /mcp',
      oauthDiscovery: 'GET /.well-known/oauth-authorization-server',
      register: 'POST /oauth/register',
      authorize: 'GET /oauth/authorize',
      token: 'POST /oauth/token',
      revoke: 'POST /oauth/revoke',
    },
  });
});

app.get('/connect', (_req: Request, res: Response) => {
  res.redirect('https://dmfintracker.web.app/login?redirect=/app/settings?tab=mcp');
});

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// ---------------------------------------------------------------------------
// Authenticated Proxy Endpoints (OpenFIGI & Yahoo Finance Quote / India Summary)
// ---------------------------------------------------------------------------
const ALLOWED_OPENFIGI_ID_TYPES = new Set([
  'ID_ISIN',
  'TICKER',
  'COMPOSITE_ID_BB_GLOBAL',
  'ID_BB_GLOBAL',
  'ID_SEDOL',
  'ID_CUSIP',
]);

app.post('/api/openfigi/mapping', apiProxyRateLimiter, authMiddleware, async (req: Request, res: Response) => {
  try {
    const jobs = req.body;
    if (!Array.isArray(jobs) || jobs.length === 0 || jobs.length > 10) {
      res.status(400).json({ error: 'Request body must be an array of 1 to 10 OpenFIGI mapping jobs' });
      return;
    }

    const sanitizedJobs = [];
    for (const job of jobs) {
      if (!job || typeof job !== 'object') {
        res.status(400).json({ error: 'Invalid OpenFIGI mapping job object' });
        return;
      }
      const idType = String((job as Record<string, unknown>).idType || '').trim();
      const idValue = String((job as Record<string, unknown>).idValue || '').trim().toUpperCase();
      if (!ALLOWED_OPENFIGI_ID_TYPES.has(idType) || !/^[A-Z0-9._-]{1,32}$/.test(idValue)) {
        res.status(400).json({ error: 'Invalid idType or idValue in OpenFIGI mapping job' });
        return;
      }
      sanitizedJobs.push({ idType, idValue });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (process.env.OPENFIGI_API_KEY) {
      headers['X-OPENFIGI-APIKEY'] = process.env.OPENFIGI_API_KEY;
    }

    const upstream = await fetch('https://api.openfigi.com/v3/mapping', {
      method: 'POST',
      headers,
      body: JSON.stringify(sanitizedJobs),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!upstream.ok) {
      res.status(502).json({ error: `OpenFIGI upstream error (${upstream.status})` });
      return;
    }
    const payload = await upstream.json();
    res.json(payload);
  } catch (err: any) {
    res.status(502).json({ error: err?.name === 'AbortError' ? 'OpenFIGI upstream timeout' : 'OpenFIGI lookup failed' });
  }
});

async function fetchYahooChartQuote(symbol: string): Promise<{
  symbol: string;
  price: number;
  prevClose: number;
  change: number;
  changePercent: number;
  volume: number;
} | null> {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  for (const host of hosts) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;
      const upstream = await fetch(url, {
        headers: { 'User-Agent': 'FinTracker/1.0' },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!upstream.ok) continue;
      const data = (await upstream.json()) as any;
      const result0 = data?.chart?.result?.[0];
      const meta = result0?.meta;
      const price = Number(meta?.regularMarketPrice);
      if (!Number.isFinite(price) || price <= 0) continue;
      const prevCloseRaw = Number(meta?.previousClose ?? meta?.chartPreviousClose);
      const hasPrev = Number.isFinite(prevCloseRaw) && prevCloseRaw > 0;
      const change = hasPrev ? price - prevCloseRaw : 0;
      const changePercent = hasPrev ? (change / prevCloseRaw) * 100 : 0;
      const rawVol = Number(meta?.regularMarketVolume ?? result0?.indicators?.quote?.[0]?.volume?.[0] ?? 0);
      return {
        symbol: String(meta?.symbol || symbol),
        price,
        prevClose: hasPrev ? prevCloseRaw : price,
        change,
        changePercent,
        volume: Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0,
      };
    } catch {
      clearTimeout(timeout);
    }
  }
  return null;
}

app.post('/api/market/quote', apiProxyRateLimiter, authMiddleware, async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const symbolRaw = typeof body.symbol === 'string' ? body.symbol.trim() : '';
    const queryRaw = typeof body.query === 'string' ? body.query.trim() : '';

    if (symbolRaw) {
      if (!/^[A-Z0-9^._=-]{1,24}$/i.test(symbolRaw)) {
        res.status(400).json({ error: 'Invalid ticker symbol format' });
        return;
      }
      const quote = await fetchYahooChartQuote(symbolRaw);
      if (!quote) {
        res.status(404).json({ error: `Quote not found for ${symbolRaw}` });
        return;
      }
      res.json(quote);
      return;
    }

    if (queryRaw) {
      if (queryRaw.length > 60) {
        res.status(400).json({ error: 'Query length exceeds maximum of 60 characters' });
        return;
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const searchUrl = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(queryRaw)}&quotesCount=5`;
      const upstream = await fetch(searchUrl, {
        headers: { 'User-Agent': 'FinTracker/1.0' },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!upstream.ok) {
        res.status(502).json({ error: 'Market symbol search failed' });
        return;
      }
      const data = (await upstream.json()) as { quotes?: Array<{ symbol?: string; exchange?: string; quoteType?: string }> };
      const quotes = data?.quotes || [];
      const nse = quotes.find((q) => q.exchange === 'NSI' || q.symbol?.endsWith('.NS'));
      const bse = quotes.find((q) => q.exchange === 'BSE' || q.symbol?.endsWith('.BO'));
      const eq = quotes.find((q) => q.quoteType === 'EQUITY');
      const resolvedSymbol = nse?.symbol || bse?.symbol || eq?.symbol || null;
      res.json({ symbol: resolvedSymbol, quotes });
      return;
    }

    res.status(400).json({ error: 'Provide either symbol or query' });
  } catch (err: any) {
    res.status(502).json({ error: err?.name === 'AbortError' ? 'Market quote upstream timeout' : 'Market quote lookup failed' });
  }
});

const INDIA_SUMMARY_UNIVERSE = [
  'RELIANCE', 'TCS', 'HDFCBANK', 'ICICIBANK', 'INFY', 'BHARTIARTL', 'SBIN', 'LICI', 'ITC', 'HINDUNILVR',
  'LT', 'BAJFINANCE', 'ADANIENT', 'HCLTECH', 'MARUTI', 'SUNPHARMA', 'ADANIPORTS', 'TITAN', 'KOTAKBANK', 'ONGC',
  'TATAMOTORS', 'NTPC', 'AXISBANK', 'ULTRACEMCO', 'ASIANPAINT', 'COALINDIA', 'BAJAJFINSV', 'M&M', 'ADANIPOWER', 'JSWSTEEL',
];
let cachedIndiaSummary: { payload: any; fetchedAt: number } | null = null;

app.get('/api/market/india-summary', apiProxyRateLimiter, authMiddleware, async (_req: Request, res: Response) => {
  try {
    if (cachedIndiaSummary && Date.now() - cachedIndiaSummary.fetchedAt < 20_000) {
      res.json(cachedIndiaSummary.payload);
      return;
    }

    const [nifty, sensex, ...stocks] = await Promise.all([
      fetchYahooChartQuote('^NSEI'),
      fetchYahooChartQuote('^BSESN'),
      ...INDIA_SUMMARY_UNIVERSE.map((s) => fetchYahooChartQuote(`${s}.NS`)),
    ]);

    const processed = stocks
      .filter((q): q is NonNullable<typeof q> => q !== null)
      .map((q) => ({
        symbol: q.symbol.replace('.NS', ''),
        name: q.symbol.replace('.NS', ''),
        currentPrice: q.price,
        change: q.change,
        changePercent: q.changePercent,
        volume: q.volume,
      }));

    if (!nifty && !sensex && processed.length === 0) {
      if (cachedIndiaSummary) {
        res.json(cachedIndiaSummary.payload);
        return;
      }
      res.status(502).json({ error: 'Upstream Indian market summary unavailable' });
      return;
    }

    const payload = {
      indexes: {
        nifty50: {
          lastPrice: nifty?.price || 0,
          dayChange: nifty?.change || 0,
          dayChangePerc: nifty?.changePercent || 0,
        },
        sensex: {
          lastPrice: sensex?.price || 0,
          dayChange: sensex?.change || 0,
          dayChangePerc: sensex?.changePercent || 0,
        },
      },
      topGainers: [...processed].sort((a, b) => b.changePercent - a.changePercent).slice(0, 10),
      topLosers: [...processed].sort((a, b) => a.changePercent - b.changePercent).slice(0, 10),
      highVolume: [...processed].sort((a, b) => b.volume - a.volume).slice(0, 10),
      timestamp: Date.now(),
    };

    cachedIndiaSummary = { payload, fetchedAt: Date.now() };
    res.json(payload);
  } catch {
    res.status(502).json({ error: 'Failed to load Indian market summary' });
  }
});

/**
 * Remote SSE & Streamable HTTP Endpoint:
 * Supports /, /sse, and /mcp paths for all AI clients (Gemini, Claude.ai, ChatGPT, Cursor, VS Code)
 */
app.all(['/', '/sse', '/mcp'], mcpRateLimiter, authMiddleware, async (req: Request, res: Response) => {
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }

  const userUid = req.authenticatedUser?.uid;
  if (!userUid) {
    res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null });
    return;
  }
  console.log(`[MCP] Request (${req.method}) on ${req.path} from authenticated user: ${userUid} (${req.authenticatedUser?.authType})`);

  // 1. Handle POST requests (Streamable HTTP or message routing)
  if (req.method === 'POST') {
    const headerSessionId = req.headers['mcp-session-id'] as string;
    const querySessionId = (req.query.sessionId as string) || (req.body?.sessionId as string);
    const sessionId = headerSessionId || querySessionId;

    // Health probe or simple ping check (e.g. from monitoring/tests)
    if (req.body?.ping) {
      res.json({
        status: 'active',
        transport: 'streamable-http',
        user: userUid,
        message: 'FinTracker MCP endpoint is operational and authenticated',
      });
      return;
    }

    if (sessionId && activeTransports.has(sessionId)) {
      const session = activeTransports.get(sessionId)!;
      if (session.uid !== userUid) {
        res.status(403).json({
          jsonrpc: '2.0',
          error: { code: -32003, message: 'Forbidden: Session belongs to a different authenticated user' },
          id: req.body?.id || null,
        });
        return;
      }
      if (session.transport instanceof StreamableHTTPServerTransport) {
        await session.transport.handleRequest(req, res, req.body);
        return;
      } else if (session.transport instanceof SSEServerTransport) {
        await session.transport.handlePostMessage(req, res, req.body);
        return;
      }
    }

    // New Streamable HTTP initialization request
    if (!sessionId && isInitializeRequest(req.body)) {
      try {
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (sid: string) => {
            console.log(`[MCP] StreamableHTTP session initialized: ${sid} for UID: ${userUid}`);
            activeTransports.set(sid, {
              transport,
              uid: userUid || '',
              email: req.authenticatedUser?.email,
              type: 'streamable',
            });
          },
        });

        transport.onclose = () => {
          const sid = transport.sessionId;
          if (sid && activeTransports.has(sid)) {
            activeTransports.delete(sid);
            console.log(`[MCP] StreamableHTTP session closed: ${sid}`);
          }
        };

        const server = createFinTrackerMcpServer(userUid);
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      } catch (initErr) {
        console.error('[MCP] Error initializing Streamable HTTP transport:', initErr);
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error initializing MCP session' },
            id: null,
          });
        }
        return;
      }
    }

    // Stateless fallback: If session is unknown, expired, or client doesn't send session ID (e.g. Gemini tool calls):
    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      const server = createFinTrackerMcpServer(userUid);
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      return;
    } catch (err: any) {
      console.error('[MCP] Error handling stateless Streamable HTTP request:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error processing MCP request' },
          id: req.body?.id || null,
        });
      }
      return;
    }
  }

  // 2. Handle GET requests (SSE stream establishment)
  if (req.method === 'GET') {
    const headerSessionId = req.headers['mcp-session-id'] as string;
    if (headerSessionId && activeTransports.has(headerSessionId)) {
      const session = activeTransports.get(headerSessionId)!;
      if (session.uid !== userUid) {
        res.status(403).json({
          jsonrpc: '2.0',
          error: { code: -32003, message: 'Forbidden: Session belongs to a different authenticated user' },
          id: null,
        });
        return;
      }
      if (session.transport instanceof StreamableHTTPServerTransport) {
        await session.transport.handleRequest(req, res);
        return;
      }
    }

    try {
      // Legacy SSE transport
      const server = createFinTrackerMcpServer(userUid);
      const transport = new SSEServerTransport('/message', res);

      activeTransports.set(transport.sessionId, {
        transport,
        uid: userUid || '',
        email: req.authenticatedUser?.email,
        type: 'sse',
      });

      console.log(`[MCP] SSE session created: ${transport.sessionId} for UID: ${userUid} (Active: ${activeTransports.size})`);

      res.on('close', () => {
        activeTransports.delete(transport.sessionId);
        console.log(`[MCP] SSE session closed: ${transport.sessionId} (Active: ${activeTransports.size})`);
      });

      await server.connect(transport);
    } catch (err) {
      console.error('[MCP] Error establishing SSE transport:', err);
      if (!res.headersSent) {
        res.status(500).send('Failed to initialize MCP SSE connection');
      }
    }
    return;
  }

  // 3. Handle DELETE requests (Close session)
  if (req.method === 'DELETE') {
    const headerSessionId = req.headers['mcp-session-id'] as string;
    const session = headerSessionId ? activeTransports.get(headerSessionId) : undefined;
    if (session && session.uid !== userUid) {
      res.status(403).json({
        jsonrpc: '2.0',
        error: { code: -32003, message: 'Forbidden: Session belongs to a different authenticated user' },
        id: null,
      });
      return;
    }
    if (session && session.transport instanceof StreamableHTTPServerTransport) {
      await session.transport.handleRequest(req, res);
      return;
    }
    res.status(404).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
    return;
  }

  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
});

/**
 * Message Endpoint: Handles JSON-RPC requests for active sessions
 * Supports both /message and /messages paths
 */
app.post(['/message', '/messages'], authMiddleware, async (req: Request, res: Response) => {
  const sessionId = (req.query.sessionId as string) || (req.headers['mcp-session-id'] as string);

  if (!sessionId) {
    res.status(400).send('Missing "sessionId" query parameter');
    return;
  }

  const session = activeTransports.get(sessionId);
  if (!session) {
    res.status(404).send(`Session with ID "${sessionId}" not found or expired`);
    return;
  }

  // Multi-tenant check: caller must match session user
  if (session.uid && req.authenticatedUser?.uid && session.uid !== req.authenticatedUser.uid) {
    res.status(403).send('Forbidden: This session belongs to a different authenticated user');
    return;
  }

  try {
    if (session.transport instanceof SSEServerTransport) {
      await session.transport.handlePostMessage(req, res, req.body);
    } else if (session.transport instanceof StreamableHTTPServerTransport) {
      await session.transport.handleRequest(req, res, req.body);
    }
  } catch (err) {
    console.error(`[MCP] Error handling message for session ${sessionId}:`, err);
    if (!res.headersSent) {
      res.status(500).send('Error processing MCP message');
    }
  }
});

// Start Express HTTP server
app.listen(PORT, () => {
  console.log('====================================================');
  console.log(`  FinTracker Remote MCP Server running on port ${PORT}`);
  console.log(`  Health Check: http://localhost:${PORT}/`);
  console.log(`  SSE Endpoint: http://localhost:${PORT}/sse`);
  console.log(`  MCP Endpoint: http://localhost:${PORT}/mcp`);
  console.log(`  OAuth Discovery: http://localhost:${PORT}/.well-known/oauth-authorization-server`);
  console.log('====================================================');
});
