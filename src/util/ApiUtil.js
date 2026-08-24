//const SIGNIN_SERVICE = "http://localhost:8081/api";
//const SIGNIN_SERVICE = "http://10.16.0.53/api";
const SIGNIN_SERVICE = "/api";
const AUTH_CLIENT_ID = "chat";

function resolveChatServiceBase() {
//  if (typeof window === "undefined") {
//    return "http://localhost:8080";
//  }
//  const host = window.location.hostname;
//  if (host === "localhost" || host === "127.0.0.1") {
//    return "http://localhost:8080";
//  }
  return "/chat";
}

function resolveChatWsBase() {
//  if (typeof window === "undefined") {
//    return "http://localhost:8080/ws";
//  }
//  const host = window.location.hostname;
//  if (host === "localhost" || host === "127.0.0.1") {
//    return "http://localhost:8080/ws";
//  }
  // Same origin via nginx /ws/ — no CORS, works with SockJS
  return "/ws";
}

export const CHAT_SERVICE = resolveChatServiceBase();
export const CHAT_WS_URL = resolveChatWsBase();

export function storeAuthTokens(tokens) {
  if (!tokens) return;
  const access = tokens.access || tokens.access_token;
  const refresh = tokens.refresh || tokens.refresh_token;
  if (access) {
    localStorage.setItem("accessToken", access);
  }
  if (refresh) {
    localStorage.setItem("refreshToken", refresh);
  }
  if (access || refresh) {
    startAuthTokenWatch();
  }
}

export function storeUserLogin(login) {
  const value = String(login || "").trim();
  if (value) {
    localStorage.setItem("userLogin", value);
  }
}

export function clearAuthTokens() {
  localStorage.removeItem("accessToken");
  localStorage.removeItem("refreshToken");
  localStorage.removeItem("userLogin");
  stopAuthTokenWatch();
}

export function hasAuthSession() {
  return !!(
    localStorage.getItem("accessToken") || localStorage.getItem("refreshToken")
  );
}

export function parseJwtPayload(token) {
  if (!token) return null;
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(normalized));
  } catch (e) {
    return null;
  }
}

export function getLoginFromToken() {
  const payload = parseJwtPayload(localStorage.getItem("accessToken"));
  if (!payload) return "";
  return String(payload.sub || payload.login || payload.username || "").trim();
}

export function resolveUserLogin(user) {
  if (user) {
    const fromUser = String(user.login || user.username || "").trim();
    if (fromUser) return fromUser;
  }
  const fromStorage = String(localStorage.getItem("userLogin") || "").trim();
  if (fromStorage) return fromStorage;
  return getLoginFromToken();
}

/** Login from the given user only — never falls back to the signed-in account. */
export function peerLogin(user) {
  if (!user) return "";
  return String(user.login || user.username || "").trim();
}

function isAccessTokenExpired(token, skewSeconds = 30) {
  const payload = parseJwtPayload(token);
  if (!payload || !payload.exp) return true;
  return payload.exp * 1000 <= Date.now() + skewSeconds * 1000;
}

const TOKEN_WATCH_INTERVAL_MS = 60 * 1000;
/** Refresh a bit before real expiry so in-flight requests stay valid. */
const TOKEN_WATCH_SKEW_SECONDS = 120;

let refreshInFlight = null;
let tokenWatchTimer = null;
let tokenWatchVisibilityBound = false;

function notifyAuthSessionExpired() {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent("auth-session-expired"));
  } catch (e) {
    /* ignore */
  }
}

function refreshAccessToken() {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  const refresh = localStorage.getItem("refreshToken");
  if (!refresh) {
    return Promise.reject(new Error("No refresh token set."));
  }

  // Live gateway (FastAPI) only allows GET /v1/auth/refresh with
  // Authorization: Bearer <refreshToken> — not POST + JSON body.
  refreshInFlight = fetch(SIGNIN_SERVICE + "/v1/auth/refresh", {
    method: "GET",
    headers: {
      Authorization: "Bearer " + refresh,
      "X-Client-Id": AUTH_CLIENT_ID,
    },
  })
    .then((response) =>
      response.json().then((json) => {
        if (!response.ok) {
          return Promise.reject(json);
        }
        storeAuthTokens(json);
        return (
          json.access ||
          json.access_token ||
          localStorage.getItem("accessToken")
        );
      })
    )
    .catch((error) => {
      clearAuthTokens();
      return Promise.reject(error);
    })
    .finally(() => {
      refreshInFlight = null;
    });

  return refreshInFlight;
}

function ensureAccessToken() {
  const access = localStorage.getItem("accessToken");
  if (access && !isAccessTokenExpired(access)) {
    return Promise.resolve(access);
  }

  if (!localStorage.getItem("refreshToken")) {
    if (!access) {
      return Promise.reject(new Error("No access token set."));
    }
    // Access exists but is expired and there is no refresh token.
    clearAuthTokens();
    return Promise.reject(new Error("Access token expired."));
  }

  return refreshAccessToken();
}

/**
 * Proactively refresh access token when missing/expired/near expiry.
 * Safe to call often — shares in-flight refresh with API requests.
 */
export function checkAndRefreshAccessToken() {
  if (!hasAuthSession()) {
    stopAuthTokenWatch();
    return Promise.resolve(null);
  }

  const access = localStorage.getItem("accessToken");
  if (access && !isAccessTokenExpired(access, TOKEN_WATCH_SKEW_SECONDS)) {
    return Promise.resolve(access);
  }

  if (!localStorage.getItem("refreshToken")) {
    clearAuthTokens();
    notifyAuthSessionExpired();
    return Promise.reject(new Error("Access token expired."));
  }

  return refreshAccessToken().catch((error) => {
    notifyAuthSessionExpired();
    return Promise.reject(error);
  });
}

function onVisibilityChangeForTokenWatch() {
  if (typeof document === "undefined") return;
  if (document.visibilityState === "visible") {
    checkAndRefreshAccessToken().catch(() => {});
  }
}

/** Start periodic access-token expiry checks (idempotent). */
export function startAuthTokenWatch() {
  if (typeof window === "undefined") return;
  if (!hasAuthSession()) return;

  if (!tokenWatchTimer) {
    checkAndRefreshAccessToken().catch(() => {});
    tokenWatchTimer = window.setInterval(() => {
      checkAndRefreshAccessToken().catch(() => {});
    }, TOKEN_WATCH_INTERVAL_MS);
  }

  if (!tokenWatchVisibilityBound && typeof document !== "undefined") {
    document.addEventListener(
      "visibilitychange",
      onVisibilityChangeForTokenWatch
    );
    tokenWatchVisibilityBound = true;
  }
}

export function stopAuthTokenWatch() {
  if (typeof window !== "undefined" && tokenWatchTimer) {
    window.clearInterval(tokenWatchTimer);
    tokenWatchTimer = null;
  }
  if (tokenWatchVisibilityBound && typeof document !== "undefined") {
    document.removeEventListener(
      "visibilitychange",
      onVisibilityChangeForTokenWatch
    );
    tokenWatchVisibilityBound = false;
  }
}

function buildHeaders(options) {
  const headers = new Headers();

  if (options.setContentType !== false) {
    headers.append("Content-Type", "application/json");
  }

  // Chat-service does not validate JWT; skip Authorization on cross-port
  // calls so simple GETs avoid noisy preflights when not proxied.
  const isChatRequest =
    typeof options.url === "string" &&
    (options.url.indexOf(CHAT_SERVICE) === 0 ||
      options.url.indexOf("/chat/") === 0 ||
      options.url.indexOf("/chat?") === 0);

  if (!isChatRequest) {
    const access = localStorage.getItem("accessToken");
    if (access) {
      headers.append("Authorization", "Bearer " + access);
    }
  }

  if (isAuthServiceUrl(options.url)) {
    headers.append("X-Client-Id", AUTH_CLIENT_ID);
  }

  return headers;
}

function parseJsonResponse(response) {
  return response.json().then((json) => {
    if (!response.ok) {
      const error = json || {};
      error.status = response.status;
      return Promise.reject(error);
    }
    return json;
  });
}

function isAuthServiceUrl(url) {
  return typeof url === "string" && url.indexOf(SIGNIN_SERVICE) === 0;
}

function isPublicAuthUrl(url) {
  if (!isAuthServiceUrl(url)) return false;
  return (
    url.indexOf("/v1/auth/login") !== -1 ||
    url.indexOf("/v1/auth/refresh") !== -1
  );
}

const request = (options) => {
  const skipAuthRefresh = !!options.skipAuthRefresh;
  const requestOptions = Object.assign({}, options);
  delete requestOptions.skipAuthRefresh;

  const execute = () => {
    const fetchOptions = Object.assign({}, requestOptions, {
      headers: buildHeaders(requestOptions),
    });
    return fetch(fetchOptions.url, fetchOptions).then(parseJsonResponse);
  };

  const needsAuthGuard =
    !skipAuthRefresh &&
    isAuthServiceUrl(requestOptions.url) &&
    !isPublicAuthUrl(requestOptions.url);

  if (!needsAuthGuard) {
    return execute();
  }

  return ensureAccessToken()
    .then(() => execute())
    .catch((error) => {
      // Retry once after refresh if the server rejected an expired access token.
      if (error && (error.status === 401 || error.status === 403)) {
        const refresh = localStorage.getItem("refreshToken");
        if (!refresh) {
          clearAuthTokens();
          return Promise.reject(error);
        }
        return refreshAccessToken().then(() => execute());
      }
      return Promise.reject(error);
    });
};

export function login(loginRequest) {
  return request({
    url: SIGNIN_SERVICE + "/v1/auth/login",
    method: "POST",
    body: JSON.stringify(loginRequest),
    skipAuthRefresh: true,
  });
}

export function refreshAuth(refreshToken) {
  const refresh =
    refreshToken || localStorage.getItem("refreshToken");
  if (!refresh) {
    return Promise.reject(new Error("No refresh token set."));
  }

  return fetch(SIGNIN_SERVICE + "/v1/auth/refresh", {
    method: "GET",
    headers: {
      Authorization: "Bearer " + refresh,
      "X-Client-Id": AUTH_CLIENT_ID,
    },
  })
    .then(parseJsonResponse)
    .then((tokens) => {
      storeAuthTokens(tokens);
      return tokens;
    });
}

/** Auth gateway uses first_name/last_name — not a single `name` field. */
export function normalizeAuthUser(user, fallbackId) {
  if (!user || typeof user !== "object") {
    if (fallbackId == null || fallbackId === "") return null;
    return { id: fallbackId, name: String(fallbackId), login: "", username: "" };
  }
  const login = String(user.login || user.username || "").trim();
  const first = String(user.first_name || user.firstName || "").trim();
  const last = String(user.last_name || user.lastName || "").trim();
  const fullName = [first, last].filter(Boolean).join(" ").trim();
  const id = user.id != null ? user.id : fallbackId;
  const name = String(
    user.name || fullName || login || user.username || id || ""
  ).trim();
  return {
    ...user,
    id,
    login,
    username: String(user.username || login || "").trim(),
    name,
    first_name: first,
    last_name: last,
  };
}

export function getCurrentUser() {
  if (!hasAuthSession()) {
    return Promise.reject("No access token set.");
  }

  return request({
    url: SIGNIN_SERVICE + "/v1/auth/current_user",
    method: "GET",
  }).then((user) => normalizeAuthUser(user));
}

export function getUserById(userId) {
  if (!hasAuthSession()) {
    return Promise.reject("No access token set.");
  }
  const id = String(userId || "").trim();
  if (!id) {
    return Promise.reject(new Error("No user id."));
  }

  return request({
    url: SIGNIN_SERVICE + "/v1/auth/user/" + encodeURIComponent(id),
    method: "GET",
    setContentType: false,
  }).then((user) => normalizeAuthUser(user, id));
}

export function listAuthUsers(page = 1, limit = 100, search = "") {
  if (!hasAuthSession()) {
    return Promise.reject("No access token set.");
  }
  let url =
    SIGNIN_SERVICE +
    "/v1/auth/users?page=" +
    encodeURIComponent(String(page)) +
    "&limit=" +
    encodeURIComponent(String(limit));
  const q = String(search || "").trim();
  if (q) {
    url += "&search=" + encodeURIComponent(q);
  }
  return request({
    url,
    method: "GET",
    setContentType: false,
  }).then((payload) => {
    const list = Array.isArray(payload)
      ? payload
      : (payload && (payload.data || payload.items || payload.users)) || [];
    return (list || []).map((user) => normalizeAuthUser(user));
  });
}

export function userDisplayName(user) {
  if (!user) return "";
  const normalized = normalizeAuthUser(user);
  return String(
    (normalized && normalized.name) ||
      user.name ||
      user.login ||
      user.username ||
      user.id ||
      ""
  ).trim();
}

/** Login line under the name — hidden when it would duplicate the title. */
export function userLoginLabel(user) {
  const login = peerLogin(user);
  if (!login) return "";
  const title = userDisplayName(user);
  if (title && title.toLowerCase() === login.toLowerCase()) {
    return "";
  }
  return login;
}

export function sortUsers(users) {
  return [...(users || [])].sort((a, b) => {
    const onlineDiff = Number(b.online) - Number(a.online);
    if (onlineDiff !== 0) return onlineDiff;
    return userDisplayName(a).localeCompare(userDisplayName(b), "ru", {
      sensitivity: "base",
    });
  });
}

export function findUsers(partial) {
  if (!hasAuthSession()) {
    return Promise.reject("No access token set.");
  }

  const query = String(partial || "").trim();
  if (!query) {
    return Promise.resolve([]);
  }

  return Promise.all([
    request({
      url:
        SIGNIN_SERVICE +
        "/v1/auth/find_user?partial=" +
        encodeURIComponent(query),
      method: "GET",
    }),
    request({
      url: CHAT_SERVICE + "/users/online",
      method: "GET",
    }).catch(() => []),
  ]).then(([payload, onlineIds]) => {
    const list = Array.isArray(payload)
      ? payload
      : (payload && (payload.items || payload.users || payload.content)) || [];
    const online = new Set((onlineIds || []).map(String));
    return sortUsers(
      (list || []).map((user) => {
        const normalized = normalizeAuthUser(user);
        return {
          ...normalized,
          online: online.has(String(normalized.id)),
        };
      })
    );
  });
}

/** @deprecated use findUsers(partial) — kept for group modals */
export function getUsers() {
  return Promise.resolve([]);
}

export function getConversations(userId) {
  if (!hasAuthSession()) {
    return Promise.reject("No access token set.");
  }

  return Promise.all([
    request({
      url:
        CHAT_SERVICE +
        "/chats?userId=" +
        encodeURIComponent(String(userId)),
      method: "GET",
      setContentType: false,
    }),
    getOnlineUserIds(),
  ]).then(([payload, onlineIds]) => {
    const list = Array.isArray(payload) ? payload : [];
    const online = new Set((onlineIds || []).map(String));
    return list.map((item) => ({
      ...item,
      id: String(item.id),
      login: item.login || item.username,
      username: item.username || item.login,
      name: item.name || item.login || item.username || item.id,
      online: item.online === true || online.has(String(item.id)),
      newMessages: item.newMessages || 0,
    }));
  });
}

export function getOnlineUserIds() {
  return request({
    url: CHAT_SERVICE + "/users/online",
    method: "GET",
  }).catch(() => []);
}

export function countNewMessages(senderId, recipientId) {
  if (!hasAuthSession()) {
    return Promise.reject("No access token set.");
  }

  return request({
    url: CHAT_SERVICE + "/messages/" + senderId + "/" + recipientId + "/count",
    method: "GET",
  });
}

export function findChatMessages(senderId, recipientId) {
  if (!hasAuthSession()) {
    return Promise.reject("No access token set.");
  }

  const url =
    CHAT_SERVICE +
    "/messages/" +
    encodeURIComponent(String(senderId)) +
    "/" +
    encodeURIComponent(String(recipientId));

  return request({
    url,
    method: "GET",
    setContentType: false,
  }).then((payload) => {
    if (Array.isArray(payload)) {
      return payload;
    }
    console.warn("findChatMessages: unexpected payload", url, payload);
    return [];
  });
}

export function findChatMessage(id) {
  if (!hasAuthSession()) {
    return Promise.reject("No access token set.");
  }

  return request({
    url: CHAT_SERVICE + "/message/" + id,
    method: "GET",
  });
}

export function uploadChatFile(file, senderId, recipientId) {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("senderId", senderId);
  formData.append("recipientId", recipientId);

  const headers = new Headers();
  if (localStorage.getItem("accessToken")) {
    headers.append(
      "Authorization",
      "Bearer " + localStorage.getItem("accessToken")
    );
  }

  return fetch(CHAT_SERVICE + "/files", {
    method: "POST",
    headers,
    body: formData,
  }).then((response) =>
    response.json().then((json) => {
      if (!response.ok) {
        return Promise.reject(json);
      }
      return json;
    })
  );
}

export function getChatFileUrl(fileId) {
  return CHAT_SERVICE + "/files/" + fileId;
}

export function getGroups(userId) {
  return request({
    url: CHAT_SERVICE + "/groups?userId=" + encodeURIComponent(userId),
    method: "GET",
  });
}

export function createGroup(payload) {
  return request({
    url: CHAT_SERVICE + "/groups",
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getGroup(groupId, userId) {
  return request({
    url:
      CHAT_SERVICE +
      "/groups/" +
      groupId +
      "?userId=" +
      encodeURIComponent(userId),
    method: "GET",
  });
}

export function joinGroup(inviteToken, userId) {
  return request({
    url: CHAT_SERVICE + "/groups/invites/" + inviteToken + "/join",
    method: "POST",
    body: JSON.stringify({ userId }),
  });
}

export function addGroupMember(groupId, userId, actorUserId, profile) {
  return request({
    url: CHAT_SERVICE + "/groups/" + groupId + "/members",
    method: "POST",
    body: JSON.stringify({
      userId,
      actorUserId,
      name: profile && (profile.name || profile.login || ""),
      login: profile && (profile.login || profile.username || ""),
    }),
  });
}

export function promoteGroupMember(groupId, userId, actorUserId) {
  return request({
    url: CHAT_SERVICE + "/groups/" + groupId + "/members/" + userId + "/promote",
    method: "POST",
    body: JSON.stringify({ actorUserId }),
  });
}

export function removeGroupMember(groupId, userId, actorUserId) {
  return request({
    url:
      CHAT_SERVICE +
      "/groups/" +
      groupId +
      "/members/" +
      userId +
      "?actorUserId=" +
      encodeURIComponent(actorUserId),
    method: "DELETE",
  });
}

export function findGroupMessages(groupId, userId) {
  return request({
    url:
      CHAT_SERVICE +
      "/groups/" +
      groupId +
      "/messages?userId=" +
      encodeURIComponent(userId),
    method: "GET",
  });
}

export function countGroupUnread(groupId, userId) {
  return request({
    url:
      CHAT_SERVICE +
      "/groups/" +
      groupId +
      "/messages/count?userId=" +
      encodeURIComponent(userId),
    method: "GET",
  });
}

export function getMessageComments(groupId, messageId, userId) {
  return request({
    url:
      CHAT_SERVICE +
      "/groups/" +
      groupId +
      "/messages/" +
      messageId +
      "/comments?userId=" +
      encodeURIComponent(userId),
    method: "GET",
  }).then((payload) => (Array.isArray(payload) ? payload : []));
}

export function toggleMessageReaction(messageId, userId, emoji) {
  return request({
    url: CHAT_SERVICE + "/messages/" + messageId + "/reactions",
    method: "POST",
    body: JSON.stringify({ userId, emoji }),
  });
}

export function editMessage(messageId, userId, content) {
  return request({
    url: CHAT_SERVICE + "/messages/" + messageId,
    method: "PATCH",
    body: JSON.stringify({ userId, content }),
  });
}

export function deleteMessage(messageId, userId) {
  return request({
    url:
      CHAT_SERVICE +
      "/messages/" +
      messageId +
      "?userId=" +
      encodeURIComponent(userId),
    method: "DELETE",
  });
}

export function editComment(groupId, messageId, commentId, userId, content) {
  return request({
    url:
      CHAT_SERVICE +
      "/groups/" +
      groupId +
      "/messages/" +
      messageId +
      "/comments/" +
      commentId,
    method: "PATCH",
    body: JSON.stringify({ userId, content }),
  });
}

export function uploadGroupFile(file, senderId, groupId) {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("senderId", senderId);
  formData.append("groupId", groupId);

  const headers = new Headers();
  if (localStorage.getItem("accessToken")) {
    headers.append(
      "Authorization",
      "Bearer " + localStorage.getItem("accessToken")
    );
  }

  return fetch(CHAT_SERVICE + "/files", {
    method: "POST",
    headers,
    body: formData,
  }).then((response) =>
    response.json().then((json) => {
      if (!response.ok) {
        return Promise.reject(json);
      }
      return json;
    })
  );
}
