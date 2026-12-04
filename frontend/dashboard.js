/* ==========================================================
   M2V Dashboard — 前端逻辑
   ========================================================== */

const DEFAULT_CLOUD_API = "https://lucazhou-suno2mv-api.hf.space";
const DEFAULT_STAGING_API = "https://lucazhou-suno2mv-api-staging.hf.space";
const DEFAULT_LOCAL_API = "http://localhost:8000";

function getDefaultApi() {
  const isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (isLocal) return DEFAULT_LOCAL_API;
  if (location.hostname.includes("staging")) return DEFAULT_STAGING_API;
  return DEFAULT_CLOUD_API;
}

function resolveApiBase() {
  // A backend-served workbench must never reuse another deployment’s API.
  if (window.M2V_API_BASE) return window.M2V_API_BASE.replace(/\/+$/, "");
  const isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  let saved = (localStorage.getItem("m2v_api_base") || "").trim();

  const isStaticCloud =
    location.hostname === "mv.fovea.si" ||
    location.hostname.endsWith(".pages.dev") ||
    location.hostname.includes("fovea.si");

  // 若在非本地环境（线上生产），但 saved 包含 localhost/127.0.0.1，必须清除
  if (!isLocal && (saved.includes("localhost") || saved.includes("127.0.0.1"))) {
    console.warn("[M2V] 清除残留的本地 API 地址:", saved);
    localStorage.removeItem("m2v_api_base");
    saved = "";
  }

  // 若 saved 错误指向了静态站域名 (mv.fovea.si / pages.dev / 相对根路径)，静态站无法提供 API，必须清除
  if (
    saved &&
    ((isStaticCloud && (saved === location.origin || saved.includes(location.host))) ||
      saved === "/" ||
      saved === "" ||
      saved.includes("fovea.si") ||
      saved.includes("pages.dev"))
  ) {
    console.warn("[M2V] 清除错误的静态站 API 地址:", saved);
    localStorage.removeItem("m2v_api_base");
    saved = "";
  }

  if (saved) return saved.replace(/\/+$/, "");
  return getDefaultApi().replace(/\/+$/, "");
}

let API = resolveApiBase();
window.m2vWorkspaceApi = () => API;
console.log("[M2V] 当前有效 API 服务地址:", API);

// ── State ────────────────────────────────────────────────
let token = localStorage.getItem("m2v_token") || null;
let refreshToken = localStorage.getItem("m2v_refresh") || null;
let authProvider = localStorage.getItem("m2v_auth_provider") || null;
let currentUser = null;
let userLoadError = "";
let pollTimer = null;

function syncAuthCookie(activeToken) {
  if (activeToken) {
    const secureFlag = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `m2v_token=${encodeURIComponent(activeToken)}; path=/; max-age=2592000; SameSite=Lax${secureFlag}`;
  } else {
    document.cookie = "m2v_token=; path=/; max-age=0; SameSite=Lax";
  }
}

if (token) {
  syncAuthCookie(token);
}

// ── DOM Helpers ──────────────────────────────────────────
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// ── API 请求封装 ─────────────────────────────────────────

async function api(path, options = {}) {
  // 确保 API 始终有效且不指向静态站
  if (!API || API === location.origin || API.includes("fovea.si") || API.includes("pages.dev")) {
    API = resolveApiBase();
  }

  const headers = options.headers || {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (!headers["Accept-Language"]) {
    headers["Accept-Language"] = (window.currentLocale === "zh") ? "zh-CN,zh;q=0.9" : "en-US,en;q=0.9";
  }
  if (options.json) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(options.json);
    delete options.json;
  }
  options.headers = headers;

  const url = `${API}${path}`;
  const res = await fetch(url, options);

  // 防护：如果返回的是 HTML 页面（例如纯静态前端未配置后端反向代理），避免 JSON 解析崩溃
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("text/html")) {
    console.error("[M2V] API 返回了 HTML 静态页面而非 JSON:", url, res.status);
    const error = new Error("Backend returned an unexpected HTML response.");
    error.status = res.status;
    throw error;
  }

  if (res.status === 401) {
    // 尝试刷新 token (Firebase ID Token 优先，随后本地 refresh_token)
    const refreshed = await tryRefresh();
    if (refreshed) {
      headers["Authorization"] = `Bearer ${token}`;
      return fetch(`${API}${path}`, options);
    }
    logout();
    return res;
  }

  return res;
}

async function tryRefresh() {
  // 1. 若当前存在 Firebase 用户，使用 Firebase Web SDK 强制获取最新 ID Token
  const fbUser = typeof firebase !== "undefined" && firebase.auth ? firebase.auth().currentUser : null;
  if (authProvider === "firebase" || fbUser) {
    try {
      const newToken = fbUser ? await fbUser.getIdToken(true) : await window.m2vAuth?.getIdToken();
      if (newToken && (fbUser || newToken !== token)) {
        token = newToken;
        localStorage.setItem("m2v_token", token);
        syncAuthCookie(token);
        return true;
      }
    } catch (fbErr) {
      console.warn("[M2V] Firebase 令牌刷新失败:", fbErr);
    }
    // A Firebase session must never fall back to another account's local token.
    return false;
  }

  // 2. 本地开发账号使用 refresh_token 刷新
  if (refreshToken) {
    try {
      const res = await fetch(`${API}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (res.ok) {
        const data = await res.json();
        token = data.access_token;
        refreshToken = data.refresh_token;
        localStorage.setItem("m2v_token", token);
        localStorage.setItem("m2v_refresh", refreshToken);
        syncAuthCookie(token);
        return true;
      }
    } catch (e) { /* ignore */ }
  }
  return false;
}


// ======================================================================
// Auth
// ======================================================================

let isLoginMode = true;
let activePasswordResetCode = null;

function setAuthMessage(text, type = "error") {
  const el = $("#auth-error");
  if (!el) return;
  el.textContent = text || "";
  if (!text) {
    el.classList.remove("error-text", "success-text");
    return;
  }
  if (type === "success") {
    el.classList.remove("error-text");
    el.classList.add("success-text");
  } else {
    el.classList.remove("success-text");
    el.classList.add("error-text");
  }
}

function showEmailVerification(user, sendFailed = false) {
  token = null;
  localStorage.removeItem("m2v_token");
  localStorage.removeItem("m2v_refresh");
  localStorage.setItem("m2v_auth_provider", "firebase");
  authProvider = "firebase";
  syncAuthCookie(null);
  showAuth();
  $("#auth-form").hidden = true;
  if ($("#auth-reset-password")) $("#auth-reset-password").style.display = "none";
  $(".auth-switch").hidden = true;
  $(".google-auth-section").style.display = "none";
  $("#email-verification").hidden = false;
  $("#verification-message").textContent = sendFailed
    ? "We couldn't send the verification email. Please try resending it."
    : `Please verify ${user?.email || 'your email address'}, then return here. Check your spam folder if needed.`;
}

async function finishVerifiedLogin(result) {
  token = result.idToken;
  authProvider = "firebase";
  refreshToken = null;
  localStorage.removeItem("m2v_refresh");
  localStorage.setItem("m2v_auth_provider", authProvider);
  localStorage.setItem("m2v_token", token);
  syncAuthCookie(token);
  if (await loadUser()) showApp();
  else throw new Error(userLoadError || "Unable to load your account. Please try again.");
}

function initAuth() {
  const form = $("#auth-form");
  const toggle = $("#auth-toggle");
  const googleBtn = $("#btn-google-login");

  $("#verification-resend")?.addEventListener("click", async () => {
    const button = $("#verification-resend");
    button.disabled = true;
    try {
      await window.m2vAuth.resendVerification();
      $("#verification-message").textContent = "Verification email sent. Please check your inbox and spam folder.";
    } catch (error) {
      $("#verification-message").textContent = window.m2vAuth.errorMessage(error);
    } finally { setTimeout(() => { button.disabled = false; }, 30000); }
  });
  $("#verification-check")?.addEventListener("click", async () => {
    const button = $("#verification-check");
    button.disabled = true;
    try {
      const result = await window.m2vAuth.checkEmailVerification();
      if (result.verificationRequired) $("#verification-message").textContent = "Email not verified yet. Open the verification link and try again.";
      else await finishVerifiedLogin(result);
    } catch (error) { $("#verification-message").textContent = window.m2vAuth.errorMessage(error); }
    finally { button.disabled = false; }
  });
  $("#verification-signout")?.addEventListener("click", async () => {
    await logout();
    $("#email-verification").hidden = true;
    $("#auth-form").hidden = false;
    isLoginMode = true;
    updateAuthUI();
    $(".auth-switch").hidden = false;
    $(".google-auth-section").style.display = "";
  });

  if (googleBtn) {
    googleBtn.addEventListener("click", async () => {
      setAuthMessage("", "");
      try {
        if (!window.m2vAuth) {
          throw new Error("Authentication is starting. Please try again shortly.");
        }
        const { user, idToken } = await window.m2vAuth.loginWithGoogle();
        token = idToken;
        authProvider = "firebase";
        refreshToken = null;
        localStorage.removeItem("m2v_refresh");
        localStorage.setItem("m2v_auth_provider", authProvider);
        localStorage.setItem("m2v_token", token);
        syncAuthCookie(token);
        const ok = await loadUser();
        if (ok) {
          showApp();
        } else {
          logout();
          throw new Error(userLoadError || "Account verification failed. Please try again.");
        }
      } catch (err) {
        console.error("Google 登录异常:", err);
        setAuthMessage(err.message || "Google sign-in failed. Please try again.", "error");
      }
    });
  }

  $("#auth-reset-password")?.addEventListener("click", async () => {
    const email = $("#auth-email").value.trim();
    if (!email) {
      setAuthMessage("Enter your email address first.", "error");
      return;
    }
    const button = $("#auth-reset-password");
    button.disabled = true;
    try {
      await window.m2vAuth.resetPassword(email);
      setAuthMessage("If an account exists for this email, you will receive a password reset link. Please check your inbox and spam folder.", "success");
    } catch (error) {
      if (error?.code === "auth/user-not-found") {
        setAuthMessage("If an account exists for this email, you will receive a password reset link. Please check your inbox and spam folder.", "success");
      } else {
        setAuthMessage(window.m2vAuth?.errorMessage(error) || error.message, "error");
      }
    } finally {
      setTimeout(() => { button.disabled = false; }, 3000);
    }
  });

  toggle.addEventListener("click", (e) => {
    e.preventDefault();
    if (activePasswordResetCode) {
      activePasswordResetCode = null;
      $("#auth-email").disabled = false;
      $("#auth-password").placeholder = "Password (at least 8 characters)";
      $(".google-auth-section").style.display = "";
      $(".auth-switch").hidden = false;
    }
    isLoginMode = !isLoginMode;
    updateAuthUI();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthMessage("", "");

    const submitBtn = $("#auth-submit");
    if (submitBtn?.disabled) return;
    if (submitBtn) submitBtn.disabled = true;

    const email = $("#auth-email").value.trim();
    const password = $("#auth-password").value;
    const username = $("#auth-username").value.trim();

    if (activePasswordResetCode) {
      try {
        if (!window.m2vAuth?.confirmPasswordReset) throw new Error("Sign-in is unavailable. Please refresh and try again.");
        await window.m2vAuth.confirmPasswordReset(activePasswordResetCode, password);
        activePasswordResetCode = null;
        await logout();
        $("#auth-email").disabled = false;
        $("#auth-email").value = "";
        $("#auth-password").value = "";
        $("#auth-password").placeholder = "Password (at least 8 characters)";
        $(".google-auth-section").style.display = "";
        $(".auth-switch").hidden = false;
        isLoginMode = true;
        updateAuthUI();
        setAuthMessage("Password updated successfully! Please sign in with your new password.", "success");
      } catch (error) {
        setAuthMessage(window.m2vAuth?.errorMessage(error) || error.message, "error");
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
      return;
    }

    try {
      if (!window.m2vAuth) throw new Error("Sign-in is unavailable. Please refresh and try again.");
      const result = isLoginMode
        ? await window.m2vAuth.loginWithEmail(email, password)
        : await window.m2vAuth.registerWithEmail(email, password, username);
      if (result.verificationRequired) {
        showEmailVerification(result.user, Boolean(result.verificationError));
        return;
      }
      await finishVerifiedLogin(result);
    } catch (error) {
      setAuthMessage(window.m2vAuth?.errorMessage(error) || error.message, "error");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function updateAuthUI() {
  setAuthMessage("", "");
  const resetBtn = $("#auth-reset-password");
  if (isLoginMode) {
    $("#auth-title").textContent = "Sign in to Fovea Studio";
    $("#auth-submit").textContent = "Sign in";
    $("#auth-toggle-text").textContent = "New to Fovea Studio?";
    $("#auth-toggle").textContent = "Create an account";
    $("#auth-username").style.display = "none";
    $("#auth-username").required = false;
    $("#auth-password").autocomplete = "current-password";
    if (resetBtn) resetBtn.style.display = "";
  } else {
    $("#auth-title").textContent = "Create your Fovea account";
    $("#auth-submit").textContent = "Create account";
    $("#auth-toggle-text").textContent = "Already have an account?";
    $("#auth-toggle").textContent = "Sign in";
    $("#auth-username").style.display = "";
    $("#auth-username").required = true;
    $("#auth-password").autocomplete = "new-password";
    if (resetBtn) resetBtn.style.display = "none";
  }
}

async function logout() {
  if (window.m2vCache && currentUser?.id) {
    try {
      await window.m2vCache.clearUserCache(currentUser.id);
    } catch (_) {}
  }
  token = null;
  refreshToken = null;
  currentUser = null;
  window.m2vBilling?.reset();
  exportSequence++;
  songSequence++; songPage=1; librarySongs.clear(); songPresentations.clear(); loadTasks.hasActive=false;
  if ($("#tasks-list")) $("#tasks-list").innerHTML="";
  for(const [id,value] of [["#song-search",""],["#song-view","active"],["#song-sort","recent"]])if($(id))$(id).value=value;
  if ($("#songs-status")) $("#songs-status").textContent="";
  if ($("#songs-page")) $("#songs-page").textContent="";
  exportSongFilter=null;
  creditSequence++;
  if (creditExpiryTimer) clearTimeout(creditExpiryTimer);
  creditExpiryTimer = null;
  if ($("#credit-history")) $("#credit-history").innerHTML = "";
  if ($("#credit-summary")) $("#credit-summary").textContent = "";
  renderCreditOverview(null);
  renderJobsSequence++;
  if (renderJobsTimer) clearTimeout(renderJobsTimer);
  loadRenderJobs.hadActive = false;
  if ($("#render-jobs-list")) $("#render-jobs-list").innerHTML = "";
  closeExportPreview();
  if ($("#exports-list")) $("#exports-list").innerHTML = "";
  authProvider = null;
  localStorage.removeItem("m2v_token");
  localStorage.removeItem("m2v_user");
  localStorage.removeItem("m2v_refresh");
  localStorage.removeItem("m2v_auth_provider");
  syncAuthCookie(null);
  const lyricIframe = $("#iframe-lyric-editor");
  if (lyricIframe) {
    lyricIframe.src = "about:blank";
    if (lyricIframe.dataset) delete lyricIframe.dataset.loadedSongId;
  }
  const motionIframe = $("#iframe-motion-studio");
  if (motionIframe) {
    motionIframe.src = "about:blank";
    if (motionIframe.dataset) delete motionIframe.dataset.loadedSongId;
  }
  if (window.m2vStudios) {
    try {
      window.m2vStudios.lyric?.destroy();
      window.m2vStudios.motion?.destroy();
    } catch (_) {}
  }
  if (window.m2vMediaArbiter) {
    try {
      window.m2vMediaArbiter.clearAll();
    } catch (_) {}
  }
  window.m2vActiveSong = null;
  if (window.m2vStore) window.m2vStore.clearUser();
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem("m2v_active_song");
    }
  } catch (_) {}
  if (window.m2vAuth && typeof window.m2vAuth.logout === "function") {
    try {
      await window.m2vAuth.logout();
    } catch (e) {
      console.warn("Firebase logout error:", e);
    }
  }
  showAuth();
}

function showAuth() {
  $("#auth-overlay").style.display = "flex";
  $("#app").style.display = "none";
  if (pollTimer) clearInterval(pollTimer);
}

window.openLyricStudio = function(songId, songTitle) {
  if(window.m2vCanOpenStudio&&!window.m2vCanOpenStudio("lyric",songId||window.m2vActiveSong?.id))return false;
  if (songId) {
    const title = songTitle || (window.librarySongs?.get(songId)?.title) || songId;
    window.m2vActiveSong = { id: songId, title: title };
    if (window.m2vStore) window.m2vStore.setActiveSong(window.m2vActiveSong);
    try {
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem("m2v_active_song", JSON.stringify(window.m2vActiveSong));
      }
    } catch (_) {}
  }
  const activeSong = window.m2vActiveSong || JSON.parse(sessionStorage.getItem("m2v_active_song") || "null");
  const titleEl = $("#lyric-bar-song-title");
  if (titleEl && activeSong?.title) titleEl.textContent = activeSong.title;
  const bcSong = $("#bc-song-name");
  const bcSep = $("#bc-sep-song");
  if (bcSong && activeSong?.title) {
    bcSong.textContent = "🎵 " + activeSong.title;
    if (bcSong.style) bcSong.style.display = "inline";
    if (bcSep && bcSep.style) bcSep.style.display = "inline";
  }
  if(window.m2vNavigateWorkspace)window.m2vNavigateWorkspace("lyric-editor-section");
  else location.hash = "lyric-editor-section";
};

window.openMotionStudio = function(songId, songTitle) {
  if(window.m2vCanOpenStudio&&!window.m2vCanOpenStudio("motion",songId||window.m2vActiveSong?.id))return false;
  if (songId) {
    const title = songTitle || (window.librarySongs?.get(songId)?.title) || songId;
    window.m2vActiveSong = { id: songId, title: title };
    if (window.m2vStore) window.m2vStore.setActiveSong(window.m2vActiveSong);
    try {
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem("m2v_active_song", JSON.stringify(window.m2vActiveSong));
      }
    } catch (_) {}
  }
  const activeSong = window.m2vActiveSong || JSON.parse(sessionStorage.getItem("m2v_active_song") || "null");
  const titleEl = $("#motion-bar-song-title");
  if (titleEl && activeSong?.title) titleEl.textContent = activeSong.title;
  const bcSong = $("#bc-song-name");
  const bcSep = $("#bc-sep-song");
  if (bcSong && activeSong?.title) {
    bcSong.textContent = "🎵 " + activeSong.title;
    if (bcSong.style) bcSong.style.display = "inline";
    if (bcSep && bcSep.style) bcSep.style.display = "inline";
  }
  if(window.m2vNavigateWorkspace)window.m2vNavigateWorkspace("motion-studio-section");
  else location.hash = "motion-studio-section";
};

function checkRedirect() {
  try {
    const params = new URLSearchParams(window.location.search);
    const redirect = params.get("redirect");
    if (
      redirect &&
      redirect.startsWith("/") &&
      !redirect.startsWith("//") &&
      redirect !== "/" &&
      redirect !== "/index.html"
    ) {
      if (redirect.startsWith("/lyric-editor")) {
        const songId = redirect.replace(/^\/lyric-editor\/?/, "");
        if (window.openLyricStudio) {
          window.openLyricStudio(songId);
          const cleanUrl = window.location.pathname + window.location.hash;
          window.history.replaceState({}, "", cleanUrl);
          return true;
        }
      } else if (redirect.startsWith("/motion-studio")) {
        const u = new URL(redirect, window.location.origin);
        const songId = u.searchParams.get("project") || u.searchParams.get("song") || "";
        if (window.openMotionStudio) {
          window.openMotionStudio(songId);
          const cleanUrl = window.location.pathname + window.location.hash;
          window.history.replaceState({}, "", cleanUrl);
          return true;
        }
      }
      window.location.href = redirect;
      return true;
    }
  } catch (e) {
    /* ignore */
  }
  return false;
}

function showApp() {
  $("#auth-overlay").style.display = "none";
  $("#app").style.display = "";
  loadTasks();
  loadExports();
  loadRenderJobs();
  loadCredits();
  window.m2vBilling?.refresh();
  startPolling();
  checkRedirect();
}

async function loadUser() {
  userLoadError = "";
  try {
    const res = await api("/api/auth/me");
    if (res.ok) {
      currentUser = await res.json();
      const displayName = currentUser.display_name || currentUser.username || "Account";
      if ($("#user-info")) $("#user-info").textContent = displayName;
      if ($("#user-email-label")) $("#user-email-label").textContent = currentUser.email || "Signed in";
      $("#user-credits").textContent = `${currentUser.credits} available`;
      if ($("#header-username-label")) $("#header-username-label").textContent = displayName;
      document.querySelectorAll?.(".avatar-circle")?.forEach?.(el => el.textContent = (displayName || "U").charAt(0).toUpperCase());
      if ($("#sidebar-credits-num")) $("#sidebar-credits-num").textContent = Number(currentUser.credits || 0).toLocaleString();
      if ($("#stat-val-available")) $("#stat-val-available").textContent = Number(currentUser.credits || 0).toLocaleString();
      if ($("#stat-val-monthly")) $("#stat-val-monthly").textContent = Number(currentUser.credits || 0).toLocaleString();
      localStorage.setItem("m2v_user", JSON.stringify({
        id: currentUser.id,
        displayName: displayName,
        email: currentUser.email,
      }));
      const fbUser = typeof firebase !== "undefined" && firebase.auth ? firebase.auth().currentUser : null;
      const isGoogle = fbUser?.providerData?.some(p => p.providerId === "google.com") || authProvider === "google";
      if ($("#btn-change-password")) $("#btn-change-password").style.display = isGoogle ? "none" : "";
      if (window.m2vStore) window.m2vStore.setUser(currentUser, authProvider);
      return true;
    }
    userLoadError = res.status >= 500
      ? `Unable to load account (HTTP ${res.status}). Check the backend database and service logs.`
      : `Account verification failed (HTTP ${res.status}). Please sign in again.`;
  } catch (e) {
    userLoadError = `Unable to load account: ${e.message}`;
    console.error("[M2V] 加载用户信息失败:", e);
  }
  currentUser = null;
  return false;
}


// ======================================================================
// Upload
// ======================================================================

function isDevMode() {
  const params = new URLSearchParams(location.search);
  let enabled = (params.get("dev") === "1" ||
                params.get("debug") === "1" ||
                params.get("mode") === "dev" ||
                (params.has("debug") && params.get("debug") !== "0" && params.get("debug") !== "false") ||
                (params.has("dev") && params.get("dev") !== "0" && params.get("dev") !== "false"));
  try {
    enabled ||= localStorage.getItem("suno2mv_dev_mode") === "true" ||
                localStorage.getItem("suno2mv_debug_mode") === "true";
  } catch (_) {}
  if (params.get("dev") === "0" || params.get("debug") === "0") {
    enabled = false;
  }
  return Boolean(enabled);
}

function applyDevMode(isDev) {
  const tabSuno = $("#tab-suno");
  const tabLocal = $("#tab-local");
  const modeTabs = $("#import-mode-tabs");
  const wrapLocalSunoUrl = $("#wrap-local-suno-url");

  if (tabSuno) tabSuno.style.display = "";
  if (tabLocal) tabLocal.style.display = "";
  if (modeTabs) modeTabs.style.display = "";
  if (wrapLocalSunoUrl) wrapLocalSunoUrl.style.display = isDev ? "" : "none";

  if (typeof initApiConfig === "function") initApiConfig();

  document.querySelectorAll(".task-suno-link").forEach((el) => {
    el.style.display = isDev ? "" : "none";
  });
}

window.toggleDevMode = function(forceState) {
  const current = isDevMode();
  const next = typeof forceState === "boolean" ? forceState : !current;
  try {
    localStorage.setItem("suno2mv_dev_mode", next ? "true" : "false");
    localStorage.setItem("suno2mv_debug_mode", next ? "true" : "false");
  } catch (_) {}
  applyDevMode(next);
  if (typeof showStatus === "function") {
    showStatus(next
      ? "🛠 Debug mode enabled: link import & dev tools unlocked"
      : "🛠 Debug mode disabled: link import hidden");
  }
  try {
    document.querySelectorAll("iframe").forEach((frame) => {
      frame.contentWindow?.postMessage?.({ type: "toggle_dev_mode", enabled: next }, "*");
    });
  } catch (_) {}
  return next;
};
window.toggleDebugMode = window.toggleDevMode;

function setupTripleClickDebug(el) {
  if (!el) return;
  let count = 0;
  let timer = null;
  el.style.cursor = "pointer";
  el.addEventListener("click", (event) => {
    // A brand link must not navigate away before the third click arrives.
    // Preserve modified clicks, including opening the link in a new tab.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || (event.button != null && event.button !== 0)) return;
    const link = el.closest?.("a[href]");
    if (link) event.preventDefault();
    count++;
    clearTimeout(timer);
    if (count >= 3) {
      count = 0;
      window.toggleDevMode();
    } else {
      timer = setTimeout(() => {
        count = 0;
        if (link) window.location.assign(link.href);
      }, 500);
    }
  });
}

// 快捷键 Ctrl+Shift+D / Cmd+Shift+D (Mac) 切换调试模式
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "D" || e.key === "d")) {
      e.preventDefault();
      window.toggleDevMode();
    }
  });

  // 监听跨页面/iframe 同步
  window.addEventListener("storage", (e) => {
    if (e.key === "suno2mv_dev_mode" || e.key === "suno2mv_debug_mode") {
      applyDevMode(isDevMode());
    }
  });
}

function initUpload() {
  applyDevMode(isDevMode());
  setupTripleClickDebug($(".workspace-brand"));
  setupTripleClickDebug($(".hero-title"));
  setupTripleClickDebug($("#auth-title"));

  const tabSuno = $("#tab-suno");
  const tabLocal = $("#tab-local");
  const sunoForm = $("#suno-form");
  const uploadForm = $("#upload-form");
  const cloudRecording = ["staging.fovea.si", "lucazhou-suno2mv-api-staging.hf.space"].includes(location.hostname);
  if (cloudRecording && sunoForm) {
    $("#cloud-recording-fields").hidden = false;
    $("#public-recording-consent").required = true;
    $("#input-suno-url").placeholder = "Paste a Suno share link";
    sunoForm.querySelector(".suno-input-hint span").textContent = "Paste a Suno share link that plays without signing in. Link Only songs work too.";
    $("#btn-suno-submit").textContent = "Record & align";
  }

  if (tabSuno && tabLocal && sunoForm && uploadForm) {
    tabSuno.addEventListener("click", () => {
      tabSuno.classList.add("active");
      tabLocal.classList.remove("active");
      sunoForm.style.display = "";
      uploadForm.style.display = "none";
    });
    tabLocal.addEventListener("click", () => {
      tabLocal.classList.add("active");
      tabSuno.classList.remove("active");
      uploadForm.style.display = "";
      sunoForm.style.display = "none";
    });
  }

  // 1. Suno 链接直接生成
  if (sunoForm) {
    sunoForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const sunoUrl = $("#input-suno-url").value.trim();
      const songTitle = $("#input-suno-title").value.trim();
      if (!sunoUrl) return;

      const isZh = window.currentLocale === "zh";
      const btn = $("#btn-suno-submit");
      btn.disabled = true;
      btn.textContent = cloudRecording
        ? (isZh ? "正在提交录音…" : "Starting cloud recording…")
        : (isZh ? "⏳ 正在导入歌曲并提取音频…" : "⏳ Importing Suno song and audio…");

      try {
        const payload = {
          suno_url: sunoUrl,
          song_title: songTitle || undefined,
          language: $("#suno-opt-lang").value,
          skip_separation: $("#suno-opt-skip-sep").checked,
          ass_only: true,
          beat_effects: $("#suno-opt-beat") ? $("#suno-opt-beat").checked : true,
          ...(cloudRecording ? {
            record_public_audio: true,
            allow_audio_recording: $("#public-recording-consent").checked,
            lyrics_text: $("#public-recording-lyrics").value.trim() || undefined,
          } : {}),
        };

        let res = await api("/api/tasks/from-suno", {
          method: "POST",
          json: payload,
        });

        // 处理用户定制歌词冲突 (单版本模型保护)
        if (res.status === 409) {
          const errData = await res.json().catch(() => ({}));
          const conflict = errData.detail;
          if (conflict && conflict.error === "custom_lyrics_conflict") {
            const promptMsg = isZh
              ? `${conflict.message}\n\n• 点击【确定】：放弃之前的自定义修改，按 Suno 原始歌词重新对齐并扣除 20 积分。\n• 点击【取消】：保留您修改过的定制歌词，直接打开项目。`
              : `${conflict.message}\n\n• Click [OK]: Overwrite your edits with Suno lyrics and realign (charges 20 credits).\n• Click [Cancel]: Keep your custom edits and open the existing project.`;
            const overwrite = window.confirm(promptMsg);
            if (overwrite) {
              res = await api("/api/tasks/from-suno", {
                method: "POST",
                json: { ...payload, overwrite_custom: true, force_realign: true },
              });
            } else if (conflict.existing_task_id) {
              window.openLyricStudio(conflict.existing_task_id);
              showStatus(isZh ? "已为您打开现有的定制歌词项目" : "Opened existing project with custom lyrics");
              return;
            }
          }
        }

        if (res.ok) {
          const data = await res.json();
          const succMsg = data.message || (isZh ? `✅ 项目创建成功: ${data.task_id.slice(0, 8)}…` : `✅ Project created: ${data.task_id.slice(0, 8)}…`);
          showStatus(succMsg);
          sunoForm.reset();
          loadTasks();
          connectProgressWS(data.task_id);
          loadCredits();
        } else {
          const err = await res.json().catch(() => ({}));
          let detail = err.detail || "";
          if (/not published|尚未公开|未公开|未发布/i.test(detail)) {
            detail = isZh
              ? "该曲目尚未公开 (Publish)，无法导入！💡 请先在 Suno 歌曲右侧菜单（...）中点击【Publish】公开发布后再试。"
              : "This song is not published (Publish required). 💡 Please click [Publish] in Suno’s song menu (…) and try again.";
          }
          const defaultMsg = isZh ? "无法创建项目" : "Unable to create project";
          showStatus(`❌ ${detail || defaultMsg}`, true);
        }
      } catch (err) {
        let msg = err.message || "";
        if (/not published|尚未公开|未公开|未发布/i.test(msg)) {
          msg = isZh
            ? "该曲目尚未公开 (Publish)，无法导入！💡 请先在 Suno 歌曲右侧菜单（...）中点击【Publish】公开发布后再试。"
            : "This song is not published (Publish required). 💡 Please click [Publish] in Suno’s song menu (…) and try again.";
        }
        const defaultMsg = isZh ? "网络连接异常" : "Network error";
        showStatus(`❌ ${msg || defaultMsg}`, true);
      } finally {
        btn.disabled = false;
        btn.textContent = cloudRecording
          ? (isZh ? "录制并对齐" : "Record & align")
          : (isZh ? "⚡ 导入并对齐歌词" : "⚡ Import & align lyrics");
      }
    });
  }

  // 2. Local upload dropzones and dual-mode lyrics
  function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
  }

  function bindDropzone({
    dropzoneEl,
    inputEl,
    emptyEl,
    filledEl,
    nameEl,
    sizeEl,
    removeBtn,
    onFileSelected,
    onFileCleared,
  }) {
    if (!dropzoneEl || !inputEl) return;

    dropzoneEl.addEventListener("click", (e) => {
      if (e.target && removeBtn && (e.target === removeBtn || removeBtn.contains?.(e.target))) {
        return;
      }
      inputEl.click?.();
    });

    dropzoneEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        inputEl.click?.();
      }
    });

    inputEl.addEventListener("change", () => {
      const file = inputEl.files?.[0];
      if (file) {
        if (nameEl) nameEl.textContent = file.name;
        if (sizeEl) sizeEl.textContent = formatFileSize(file.size);
        if (emptyEl) emptyEl.style.display = "none";
        if (filledEl) filledEl.style.display = "flex";
        onFileSelected?.(file);
      }
    });

    if (removeBtn) {
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        try { inputEl.value = ""; } catch (_) {}
        if (emptyEl) emptyEl.style.display = "flex";
        if (filledEl) filledEl.style.display = "none";
        onFileCleared?.();
      });
    }

    dropzoneEl.addEventListener("dragover", (e) => {
      e.preventDefault?.();
      dropzoneEl.classList?.add("dragover");
    });

    ["dragleave", "dragend"].forEach((evt) => {
      dropzoneEl.addEventListener(evt, () => {
        dropzoneEl.classList?.remove("dragover");
      });
    });

    dropzoneEl.addEventListener("drop", (e) => {
      e.preventDefault?.();
      dropzoneEl.classList?.remove("dragover");
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        try {
          inputEl.files = files;
        } catch (_) {}
        const file = files[0];
        if (nameEl) nameEl.textContent = file.name;
        if (sizeEl) sizeEl.textContent = formatFileSize(file.size);
        if (emptyEl) emptyEl.style.display = "none";
        if (filledEl) filledEl.style.display = "flex";
        onFileSelected?.(file);
      }
    });
  }

  // Bind audio dropzone
  bindDropzone({
    dropzoneEl: $("#dropzone-mp3"),
    inputEl: $("#file-mp3"),
    emptyEl: $("#dropzone-mp3-empty"),
    filledEl: $("#dropzone-mp3-filled"),
    nameEl: $("#label-mp3-name"),
    sizeEl: $("#label-mp3-size"),
    removeBtn: $("#btn-remove-mp3"),
    onFileSelected: (file) => {
      const titleInput = $("#local-song-title");
      if (titleInput && !titleInput.value?.trim()) {
        titleInput.value = file.name.replace(/\.[^/.]+$/, "");
      }
    },
    onFileCleared: () => {},
  });

  // Bind cover image dropzone
  bindDropzone({
    dropzoneEl: $("#dropzone-cover"),
    inputEl: $("#file-cover"),
    emptyEl: $("#dropzone-cover-empty"),
    filledEl: $("#dropzone-cover-filled"),
    nameEl: $("#label-cover-name"),
    sizeEl: $("#label-cover-size"),
    removeBtn: $("#btn-remove-cover"),
    onFileSelected: (file) => {
      const preview = $("#preview-cover-img");
      if (preview && typeof window !== "undefined" && window.URL?.createObjectURL) {
        try {
          preview.src = window.URL.createObjectURL(file);
        } catch (_) {}
      }
    },
    onFileCleared: () => {
      const preview = $("#preview-cover-img");
      if (preview) preview.src = "";
    },
  });

  // Bind lyrics file dropzone
  bindDropzone({
    dropzoneEl: $("#dropzone-lyrics"),
    inputEl: $("#file-lyrics"),
    emptyEl: $("#dropzone-lyrics-empty"),
    filledEl: $("#dropzone-lyrics-filled"),
    nameEl: $("#label-lyrics-name"),
    sizeEl: $("#label-lyrics-size"),
    removeBtn: $("#btn-remove-lyrics"),
    onFileSelected: () => {},
    onFileCleared: () => {},
  });

  // Lyrics mode switcher (Paste vs Upload)
  let lyricsMode = "paste";
  const pillPaste = $("#pill-lyrics-paste");
  const pillUpload = $("#pill-lyrics-upload");
  const wrapPaste = $("#wrap-lyrics-paste");
  const wrapUpload = $("#wrap-lyrics-upload");
  const lyricsTextarea = $("#input-lyrics-text");

  if (pillPaste && pillUpload && wrapPaste && wrapUpload) {
    pillPaste.addEventListener("click", () => {
      lyricsMode = "paste";
      pillPaste.classList.add("active");
      pillPaste.setAttribute?.("aria-selected", "true");
      pillUpload.classList.remove("active");
      pillUpload.setAttribute?.("aria-selected", "false");
      wrapPaste.style.display = "";
      wrapUpload.style.display = "none";
    });

    pillUpload.addEventListener("click", () => {
      lyricsMode = "upload";
      pillUpload.classList.add("active");
      pillUpload.setAttribute?.("aria-selected", "true");
      pillPaste.classList.remove("active");
      pillPaste.setAttribute?.("aria-selected", "false");
      wrapUpload.style.display = "";
      wrapPaste.style.display = "none";
    });
  }

  // Textarea drag & drop auto-read
  if (lyricsTextarea) {
    lyricsTextarea.addEventListener("dragover", (e) => {
      e.preventDefault?.();
      lyricsTextarea.classList?.add("dragover");
    });
    ["dragleave", "dragend"].forEach((evt) => {
      lyricsTextarea.addEventListener(evt, () => {
        lyricsTextarea.classList?.remove("dragover");
      });
    });
    lyricsTextarea.addEventListener("drop", (e) => {
      e.preventDefault?.();
      lyricsTextarea.classList?.remove("dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file && typeof FileReader !== "undefined") {
        const reader = new FileReader();
        reader.onload = () => {
          lyricsTextarea.value = reader.result;
          showStatus(`📄 Loaded lyrics from ${file.name}`);
        };
        reader.readAsText(file);
      }
    });
  }

  function resetUploadForm() {
    if (uploadForm) uploadForm.reset();
    try {
      if ($("#file-mp3")) $("#file-mp3").value = "";
      if ($("#file-cover")) $("#file-cover").value = "";
      if ($("#file-lyrics")) $("#file-lyrics").value = "";
    } catch (_) {}
    if (lyricsTextarea) lyricsTextarea.value = "";
    if ($("#preview-cover-img")) $("#preview-cover-img").src = "";
    if ($("#dropzone-mp3-empty")) $("#dropzone-mp3-empty").style.display = "flex";
    if ($("#dropzone-mp3-filled")) $("#dropzone-mp3-filled").style.display = "none";
    if ($("#dropzone-cover-empty")) $("#dropzone-cover-empty").style.display = "flex";
    if ($("#dropzone-cover-filled")) $("#dropzone-cover-filled").style.display = "none";
    if ($("#dropzone-lyrics-empty")) $("#dropzone-lyrics-empty").style.display = "flex";
    if ($("#dropzone-lyrics-filled")) $("#dropzone-lyrics-filled").style.display = "none";
  }

  // Form submit handler
  if (uploadForm) {
    uploadForm.addEventListener("submit", async (e) => {
      e.preventDefault();

      const mp3Input = $("#file-mp3");
      const mp3File = mp3Input?.files?.[0];
      if (!mp3File) {
        showStatus("⚠️ Please choose an audio file (MP3, WAV, or FLAC).", true);
        return;
      }

      const lyricsTextInput = $("#input-lyrics-text");
      const lyricsText = lyricsTextInput?.value?.trim() || "";
      const lyricsFileInput = $("#file-lyrics");
      let lyricsFile = lyricsFileInput?.files?.[0];

      if (lyricsMode === "paste" || (lyricsText && !lyricsFile)) {
        if (!lyricsText && !lyricsFile) {
          showStatus("⚠️ Please paste your song lyrics or upload a lyrics file.", true);
          lyricsTextInput?.focus?.();
          return;
        }
        if (lyricsText) {
          try {
            lyricsFile = new File([lyricsText], "lyrics.txt", { type: "text/plain;charset=utf-8" });
          } catch (_) {
            lyricsFile = new Blob([lyricsText], { type: "text/plain;charset=utf-8" });
          }
        }
      } else if (!lyricsFile) {
        showStatus("⚠️ Please upload a lyrics file (.txt or .lrc) or switch to Paste Lyrics.", true);
        return;
      }

      const coverFile = $("#file-cover")?.files?.[0];

      const btn = $("#btn-upload");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "⏳ Uploading…";
      }

      const form = new FormData();
      form.append("mp3", mp3File);
      form.append("lyrics", lyricsFile, "lyrics.txt");
      if (lyricsText) {
        form.append("lyrics_text", lyricsText);
      }
      if (coverFile) {
        form.append("cover", coverFile);
      }

      // Query params
      const params = new URLSearchParams();
      params.set("language", $("#opt-lang")?.value || "auto");
      params.set("ass_only", "true");
      if ($("#opt-skip-sep")?.checked) params.set("skip_separation", "true");
      if ($("#opt-beat") ? $("#opt-beat").checked : true) params.set("beat_effects", "true");

      const localSongTitle = $("#local-song-title")?.value?.trim();
      const localSunoUrl = $("#local-suno-url")?.value?.trim();
      if (localSongTitle) params.set("song_title", localSongTitle);
      if (localSunoUrl) params.set("suno_url", localSunoUrl);

      try {
        const res = await api(`/api/upload?${params}`, {
          method: "POST",
          body: form,
        });

        if (res.ok) {
          const data = await res.json();
          showStatus(`✅ Project created: ${data.task_id.slice(0, 8)}…`);
          resetUploadForm();
          loadTasks();
          loadCredits();
          // Connect WebSocket to track progress
          connectProgressWS(data.task_id);
        } else {
          showStatus(`❌ ${await uploadResponseError(res)}`, true);
        }
      } catch (e) {
        console.error("[M2V] Audio upload request failed:", e);
        showStatus(`❌ ${uploadRequestError(e)}`, true);
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "⚡ Upload & align lyrics";
        }
      }
    });
  }
}


// ======================================================================
// Tasks
// ======================================================================

let songPage = 1, songSequence = 0, songSearchTimer;
let librarySongs = new Map();
const songPresentations = new Map();

async function loadTasks(page = songPage) {
  if (!Number.isInteger(page)) page = songPage;
  const uid = currentUser?.id, sequence = ++songSequence;
  if (!uid) return;
  const query = new URLSearchParams({page:String(page),page_size:"12",
    q:$("#song-search")?.value || "",view:$("#song-view")?.value || "active",
    sort:$("#song-sort")?.value || "recent"});
  $("#songs-status").textContent = "Loading your songs…";
  try {
    const res = await api(`/api/songs?${query}`);
    if (!res.ok) throw Error(`Unable to load songs (HTTP ${res.status}). Please retry.`);
    const data = await res.json();
    if (sequence !== songSequence || currentUser?.id !== uid) return;
    if (!data.songs.length && data.total && page > 1) return loadTasks(page-1);
    songPage = page;
    librarySongs = new Map(data.songs.map(song => [song.id,song]));
    loadTasks.hasActive = data.active_count > 0;
    const list = $("#tasks-list");
    const expanded = new Set(Array.from(list.querySelectorAll('.song-card')).filter(card=>card.querySelector('details')?.open).map(card=>card.id));
    list.innerHTML = data.songs.map(renderSong).join("");
    void loadSongPresentations(data.songs,uid,sequence);
    list.querySelectorAll('.song-card').forEach(card=>{if(expanded.has(card.id))card.querySelector('details').open=true;});
    $("#tasks-empty").style.display = data.songs.length ? "none" : "";
    $("#songs-status").textContent = `${data.total} ${data.total===1?"song":"songs"} in this view · ${data.total_songs} in your library`;
    $("#songs-page").textContent = `Page ${page} of ${Math.max(1,Math.ceil(data.total/12))}`;
    $("#songs-prev").disabled = page <= 1;
    $("#songs-next").disabled = page*12 >= data.total;
    list.querySelectorAll("[data-action]").forEach(btn=>btn.addEventListener("click",handleTaskAction));
    list.querySelectorAll("[data-song-action]").forEach(btn=>btn.addEventListener("click",()=>handleSongAction(btn)));
  } catch (error) {
    if (sequence === songSequence && currentUser?.id === uid) $("#songs-status").textContent = error.message;
  }
}

function renderSong(song) {
  const id=escapeHtml(song.id), current=song.current_task_id;
  const labels={pending:"Import queued",processing:"Aligning lyrics",completed:"Ready to edit",failed:song.current_task_id?"Latest import failed · previous lyrics available":"Import failed"};
  const latest=song.versions?.find(v=>v.id===song.latest_task_id);
  const lyrics=song.versions?.find(v=>v.id===current);
  const isZh = window.currentLocale === 'zh';
  if (latest?.source_recording && ["pending", "processing"].includes(song.status)) {
    labels.pending = isZh ? "已排队录制" : "Recording queued";
    if (latest.current_step === "preprocessing" && song.progress <= 8) {
      labels.processing = isZh ? "正在云端录制音频" : "Recording audio in the cloud";
    }
  }
  const retryBtn = song.status === 'failed' && song.latest_task_id
    ? `<button class="btn btn-primary btn-sm" data-action="retry-alignment" data-task-id="${encodeURIComponent(song.latest_task_id)}">${isZh ? '重新对齐 (-20 积分)' : 'Retry alignment (-20 credits)'}</button>`
    : '';
  return `<article class="song-card" id="song-${id}" data-status="${escapeHtml(song.status)}">
    <div class="song-heading"><span class="song-initial" aria-hidden="true">${escapeHtml((song.title||'♫').slice(0,1))}</span><div><h3>${escapeHtml(song.title)}</h3><span class="song-artist">${escapeHtml(song.artist||'')}</span><p>${song.export_count} ${song.export_count===1?"video":"videos"}${song.archived?' · Archived':''}</p></div>
    <button class="song-star" data-song-action="star" data-song="${id}" aria-label="${song.starred?'Unfavorite':'Favorite'} song" aria-pressed="${song.starred}">${song.starred?'★':'☆'}</button></div>
    <p class="song-state">${escapeHtml(song.status==='completed'&&!current?'Import finished':labels[song.status]||song.status)}${song.status==='processing'?` · ${Math.max(0,Math.min(100,Number(song.progress)||0))}%`:''}</p>
    <p class="song-updated">Updated ${escapeHtml(new Date(song.updated_at).toLocaleDateString())}</p>
    <div class="task-actions">${current?`<a class="btn btn-primary btn-sm" href="/lyric-editor/${encodeURIComponent(current)}" data-action="open-studio" data-studio="lyric" data-task-id="${encodeURIComponent(current)}" data-song-id="${id}">Edit lyrics</a><a class="btn btn-sm btn-outline" href="/motion-studio?project=${encodeURIComponent(current)}" data-action="open-studio" data-studio="motion" data-task-id="${encodeURIComponent(current)}" data-song-id="${id}">Design video</a>`:''}
    ${retryBtn}
    ${song.export_count?`<button class="btn btn-sm btn-outline" data-song-action="exports" data-song="${id}">View videos</button>`:''}
    <button class="btn btn-sm btn-outline" data-song-action="archive" data-song="${id}">${song.archived?'Restore':'Archive'}</button></div>
    ${latest?.error?`<p class="error-text">${escapeHtml(latest.error)}</p>`:''}</article>`;
}

async function handleSongAction(button) {
  const song=librarySongs.get(button.dataset.song), action=button.dataset.songAction, uid=currentUser?.id;
  if (!song || !uid) return;
  if (action === "exports") {
    closeExportPreview();
    exportSongFilter = song.export_task_ids || song.versions.map(v=>v.id);
    await loadExports(1);
    window.location.hash = "exports-section";
    $("#exports-section").scrollIntoView?.({behavior:"smooth"});
    return;
  }
  if (!['star','archive'].includes(action)) return;
  const changes=action==='star'?{starred:!song.starred}:{archived:!song.archived};
  button.disabled=true;
  try {
    const res=await api(`/api/songs/${song.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(changes)});
    if(!res.ok)throw Error('Unable to update your song. Please retry.');
    if(currentUser?.id===uid)await loadTasks();
  }catch(error){if(currentUser?.id===uid)$("#songs-status").textContent=error.message;}
  finally{button.disabled=false;}
}

async function loadSongPresentations(songs,uid,sequence) {
  await Promise.allSettled(songs.map(async song=>{
    const task=song.current_task_id||song.latest_task_id;
    const key=uid+':'+task+':'+song.updated_at;
    try{
      let data=songPresentations.get(key);
      if(!data||data.until<Date.now()){
        const response=await api(`/api/songs/versions/${encodeURIComponent(task)}/presentation`);
        if(!response.ok)return;
        data={...await response.json(),until:Date.now()+12*60*1000};
        if(currentUser?.id!==uid)return;
        songPresentations.set(key,data);
      }
      if(currentUser?.id!==uid||sequence!==songSequence)return;
      const card=document.getElementById('song-'+song.id);if(!card)return;
      card.querySelector('.song-artist').textContent=data.artist||'';
      if(data.cover_url){
        const source=new URL(data.cover_url,API||location.origin);
        if(!/^https?:$/.test(source.protocol))return;
        const image=document.createElement('img');image.alt='';image.loading='lazy';image.referrerPolicy='no-referrer';image.src=source.href;
        image.onerror=()=>image.remove();card.querySelector('.song-initial').append(image);
      }
    }catch{/* Artwork is optional; never block the song library. */}
  }));
}

function initSongLibrary() {
  $("#song-search")?.addEventListener("input",()=>{clearTimeout(songSearchTimer);songSearchTimer=setTimeout(()=>loadTasks(1),250);});
  for(const id of ["#song-view","#song-sort"])$(id)?.addEventListener("change",()=>loadTasks(1));
  $("#songs-prev")?.addEventListener("click",()=>loadTasks(songPage-1));
  $("#songs-next")?.addEventListener("click",()=>loadTasks(songPage+1));
}

function renderTask(task) {
  const statusMap = {
    pending: "⏳ Queued",
    processing: "🔄 Processing",
    completed: "✅ Completed",
    failed: "❌ Failed",
  };

  const stepMap = {
    queued: "Queued",
    preprocessing: "Preparing lyrics",
    separating: "Separating vocals",
    aligning: "Aligning words",
    subtitle: "Generating subtitles",
    compositing: "Rendering video",
    done: "Done",
    error: "Error",
  };

  const statusText = statusMap[task.status] || task.status;
  const stepText = task.source_recording && task.current_step === "preprocessing" && task.progress <= 8
    ? "Recording audio in the cloud" : stepMap[task.current_step] || task.current_step;
  const date = new Date(task.created_at).toLocaleString();

  let progressBar = "";
  if (task.status === "processing") {
    progressBar = `
      <div class="progress-bar">
        <div class="progress-fill" style="width:${task.progress}%">${task.progress}%</div>
      </div>
      <span class="step-text">${stepText}</span>
    `;
  }

  let actions = "";
  if (task.status === "completed") {
    if (task.output_mp4_key) {
      actions += `<button class="btn btn-sm" data-action="download" data-task="${task.id}" data-type="mp4">📹 Download MP4</button>`;
    }
    if (task.alignment_json_key) {
      actions += `
        <div class="dropdown-wrapper" style="position: relative; display: inline-block;">
          <button class="btn btn-sm" data-action="toggle-lyrics-menu" data-target="lyrics-menu-${task.id}" title="导出多格式同步歌词与字幕">📥 导出歌词 ▾</button>
          <div id="lyrics-menu-${task.id}" class="dropdown-menu" style="display: none; position: absolute; bottom: calc(100% + 4px); left: 0; min-width: 250px; background: #1e293b; border: 1px solid #475569; border-radius: 8px; box-shadow: 0 10px 25px rgba(0,0,0,0.6); z-index: 1000; padding: 6px 0; text-align: left;">
            <div style="padding: 4px 12px; font-size: 11px; color: #94a3b8; font-weight: 600; text-transform: uppercase;">Apple Music TTML</div>
            <button class="dropdown-item btn-menu" data-action="download" data-task="${task.id}" data-type="ttml" style="display: block; width: 100%; padding: 6px 12px; background: none; border: none; color: #f1f5f9; text-align: left; font-size: 12px; cursor: pointer;">🍎 TTML (自动语言识别)</button>
            <button class="dropdown-item btn-menu" data-action="download" data-task="${task.id}" data-type="ttml" data-query="lang=zh-Hans" style="display: block; width: 100%; padding: 6px 12px; background: none; border: none; color: #f1f5f9; text-align: left; font-size: 12px; cursor: pointer;">🍎 TTML (简体 zh-Hans)</button>
            <button class="dropdown-item btn-menu" data-action="download" data-task="${task.id}" data-type="ttml" data-query="lang=zh-Hant" style="display: block; width: 100%; padding: 6px 12px; background: none; border: none; color: #f1f5f9; text-align: left; font-size: 12px; cursor: pointer;">🍎 TTML (繁体 zh-Hant)</button>
            <button class="dropdown-item btn-menu" data-action="download" data-task="${task.id}" data-type="ttml" data-query="ruby=pinyin" style="display: block; width: 100%; padding: 6px 12px; background: none; border: none; color: #f1f5f9; text-align: left; font-size: 12px; cursor: pointer;">🍎 TTML (带拼音 Ruby 注音)</button>
            <div style="height: 1px; background: #334155; margin: 4px 0;"></div>
            <div style="padding: 4px 12px; font-size: 11px; color: #94a3b8; font-weight: 600; text-transform: uppercase;">Standard LRC</div>
            <button class="dropdown-item btn-menu" data-action="download" data-task="${task.id}" data-type="lrc" style="display: block; width: 100%; padding: 6px 12px; background: none; border: none; color: #f1f5f9; text-align: left; font-size: 12px; cursor: pointer;">📜 LRC (标准单行)</button>
            <button class="dropdown-item btn-menu" data-action="download" data-task="${task.id}" data-type="lrc" data-query="lang=zh-Hant" style="display: block; width: 100%; padding: 6px 12px; background: none; border: none; color: #f1f5f9; text-align: left; font-size: 12px; cursor: pointer;">📜 LRC (繁体 zh-Hant)</button>
            <button class="dropdown-item btn-menu" data-action="download" data-task="${task.id}" data-type="lrc" data-query="pinyin=true" style="display: block; width: 100%; padding: 6px 12px; background: none; border: none; color: #f1f5f9; text-align: left; font-size: 12px; cursor: pointer;">📜 LRC (拼音 + 中文双行)</button>
            <div style="height: 1px; background: #334155; margin: 4px 0;"></div>
            <button class="dropdown-item btn-menu" data-action="download" data-task="${task.id}" data-type="zip" style="display: block; width: 100%; padding: 6px 12px; background: none; border: none; color: #38bdf8; text-align: left; font-size: 12px; font-weight: 600; cursor: pointer;">📦 下载全套分发包 (.zip)</button>
          </div>
        </div>
      `;
      actions += `<a class="btn btn-sm" href="/lyric-editor/${encodeURIComponent(task.id)}" data-action="open-studio" data-studio="lyric" data-task-id="${encodeURIComponent(task.id)}" data-song-id="${encodeURIComponent(task.id)}">✏️ Edit lyrics</a>`;
    }
  }
  if (task.status === "failed" && task.error_message) {
    actions += `<span class="error-text" title="${escapeHtml(task.error_message)}">💬 View error</span>`;
  }
  actions += `<button class="btn btn-sm btn-danger" data-action="delete" data-task="${task.id}">🗑️</button>`;

  const displayTitle = task.song_title || task.title || "Untitled";
  const sunoLink = (task.suno_url && isDevMode())
    ? `<div class="task-suno-link"><a href="${escapeHtml(task.suno_url)}" target="_blank" rel="noopener noreferrer">🔗 Original song link</a></div>`
    : "";

  return `
    <div class="task-card" id="task-${task.id}" data-status="${task.status}">
      <div class="task-header">
        <strong class="task-title">🎵 ${escapeHtml(displayTitle)}</strong>
        <span class="task-status">${statusText}</span>
      </div>
      ${sunoLink}
      ${progressBar}
      <div class="task-meta">
        <span>Created: ${date}</span>
      </div>
      <div class="task-actions">${actions}</div>
    </div>
  `;
}

async function handleTaskAction(e) {
  const btn = e.currentTarget;
  const action = btn.dataset.action;
  const taskId = btn.dataset.task;

  if (action === "open-studio") {
    e.preventDefault();
    const studio = btn.dataset.studio;
    const songId = btn.dataset.songId || taskId;
    const task = decodeURIComponent(btn.dataset.taskId || taskId || "");
    const song = librarySongs?.get(songId);
    const title = song?.title || btn.dataset.songTitle || task;
    if (studio === "lyric" && window.openLyricStudio) {
      window.openLyricStudio(task, title);
    } else if (studio === "motion" && window.openMotionStudio) {
      window.openMotionStudio(task, title);
    }
    return;
  }

  if (action === "retry-alignment") {
    e.preventDefault();
    const task = decodeURIComponent(btn.dataset.taskId || taskId || "");
    if (!task) return;
    const isZh = window.currentLocale === "zh";
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = isZh ? "正在重新对齐…" : "Retrying…";
    try {
      const res = await api(`/api/tasks/${encodeURIComponent(task)}/retry`, { method: "POST" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || (isZh ? "重试对齐失败，请检查积分或网络" : "Retry failed."));
      }
      connectProgressWS(task);
      await loadTasks();
      await loadCredits();
    } catch (err) {
      alert(err.message);
      btn.textContent = originalText;
      btn.disabled = false;
    }
    return;
  }

  if (action === "toggle-lyrics-menu") {
    e.stopPropagation();
    const menuId = btn.dataset.target;
    const menu = menuId ? document.getElementById(menuId) : btn.nextElementSibling;
    if (menu) {
      const isVisible = menu.style.display === "block";
      document.querySelectorAll(".dropdown-menu").forEach(m => { m.style.display = "none"; });
      menu.style.display = isVisible ? "none" : "block";
    }
    return;
  }

  if (action === "download") {
    const type = btn.dataset.type;
    const query = btn.dataset.query ? `?${btn.dataset.query}` : "";
    const originalText = btn.textContent;
    btn.textContent = "Downloading...";
    btn.disabled = true;
    try {
      const parentMenu = btn.closest ? btn.closest(".dropdown-menu") : null;
      if (parentMenu) parentMenu.style.display = "none";

      const res = await api(`/api/tasks/${taskId}/download/${type}${query}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      const disposition = res.headers.get("content-disposition");
      let defaultExt = type === "alignment" ? "json" : (type === "zip" || type === "bundle" ? "zip" : type);
      let filename = `task_${taskId.slice(0, 8)}.${defaultExt}`;
      if (disposition) {
        const fnStarMatch = disposition.match(/filename\*=UTF-8''([^;\n]+)/i);
        if (fnStarMatch && fnStarMatch[1]) {
          filename = decodeURIComponent(fnStarMatch[1]);
        } else if (disposition.includes("filename=")) {
          const match = disposition.match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
          if (match && match[1]) {
            filename = match[1].replace(/['"]/g, "");
          }
        }
      }
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch (err) {
      alert(`Download failed: ${err.message}`);
    } finally {
      btn.textContent = originalText;
      btn.disabled = false;
    }
    return;
  } else if (action === "delete") {
    if (!confirm("Delete this lyric version and its exported videos? Other versions of the song will be kept.")) return;
    const res = await api(`/api/tasks/${taskId}`, { method: "DELETE" });
    if (res.ok) loadTasks();
  }
}


// ======================================================================
// WebSocket Progress
// ======================================================================

function connectProgressWS(taskId) {
  const currentToken = token || localStorage.getItem("m2v_token") || "";
  let wsUrl = "";
  if (API) {
    try {
      const u = new URL(API, location.href);
      const wsProto = u.protocol === "https:" ? "wss:" : "ws:";
      wsUrl = `${wsProto}//${u.host}/ws/tasks/${taskId}/progress`;
    } catch (e) {
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      wsUrl = `${protocol}//${location.host}/ws/tasks/${taskId}/progress`;
    }
  } else {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    wsUrl = `${protocol}//${location.host}/ws/tasks/${taskId}/progress`;
  }
  if (currentToken) {
    wsUrl += `?token=${encodeURIComponent(currentToken)}`;
  }
  const ws = new WebSocket(wsUrl);

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      updateTaskProgress(data);
    } catch (e) { /* ignore */ }
  };

  ws.onclose = () => {
    // 任务完成后刷新列表
    setTimeout(loadTasks, 500);
    loadUser();  // 刷新配额
    loadCredits();
  };
}

function updateTaskProgress(data) {
  const card = $(`#task-${data.task_id}`);
  if (!card) {
    loadTasks();
    return;
  }

  const progressFill = card.querySelector(".progress-fill");
  if (progressFill) {
    progressFill.style.width = `${data.progress}%`;
    progressFill.textContent = `${data.progress}%`;
  }

  const stepText = card.querySelector(".step-text");
  if (stepText) {
    stepText.textContent = data.message || data.current_step;
  }

  if (data.current_step === "done" || data.current_step === "error") {
    setTimeout(loadTasks, 500);
    loadCredits();
  }
}


// ======================================================================
// Polling (fallback when WebSocket unavailable)
// ======================================================================

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    // 检查是否有进行中的任务
    const processing = document.querySelectorAll('[data-status="processing"], [data-status="pending"]');
    if (processing.length > 0 || loadTasks.hasActive) {
      await loadTasks();
    }
  }, 5000);
}


// ======================================================================
// Utils
// ======================================================================

function showStatus(msg, isError = false) {
  // 简单 toast
  const toast = document.createElement("div");
  toast.className = `toast ${isError ? "toast-error" : "toast-success"}`;
  toast.textContent = msg;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}
window.showStatus = showStatus;

async function uploadResponseError(res) {
  let detail = "";
  try {
    const body = await res.json();
    detail = typeof body.detail === "string" ? body.detail : "";
  } catch (_) { /* A proxy can return non-JSON errors. */ }
  return detail || `Upload failed (HTTP ${res.status}). Check your project list before retrying.`;
}

function uploadRequestError(error) {
  const status = Number.isInteger(error?.status) ? ` (HTTP ${error.status})` : "";
  return `Upload could not be completed${status}. Check your connection and project list before retrying.`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}


function initApiConfig() {
  // API endpoint is configured by deployment, not through the user interface.
  for (const selector of ["#api-config-login", "#btn-config-api-app"]) {
    const element = $(selector);
    if (element) element.style.display = "none";
  }
}

// ======================================================================
// Init
// ======================================================================

document.addEventListener("DOMContentLoaded", async () => {
  initApiConfig();
  initSongLibrary();
  initExportLibrary();
  initCredits();
  initAuth();
  initUpload();

  // 退出与刷新按钮
  $("#btn-logout").addEventListener("click", logout);
  $("#btn-refresh").addEventListener("click", loadTasks);

  // 全局关闭下拉菜单
  document.addEventListener("click", (e) => {
    if (!e.target.closest || !e.target.closest(".dropdown-wrapper")) {
      document.querySelectorAll(".dropdown-menu").forEach(m => { m.style.display = "none"; });
    }
  });

  // 修改显示昵称
  const btnEditNickname = $("#btn-edit-nickname");
  if (btnEditNickname) {
    btnEditNickname.addEventListener("click", async () => {
      if (!currentUser) return;
      const currentName = currentUser.display_name || currentUser.username || "";
      const newName = prompt("Enter your display name (up to 64 characters):", currentName);
      if (newName === null) return;
      const trimmed = newName.trim();
      try {
        const res = await api("/api/auth/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ display_name: trimmed }),
        });
        if (res.ok) {
          currentUser = await res.json();
          const displayName = currentUser.display_name || currentUser.username || "Account";
          if ($("#user-info")) $("#user-info").textContent = displayName;
          if ($("#header-username-label")) $("#header-username-label").textContent = displayName;
          document.querySelectorAll?.(".avatar-circle")?.forEach?.(el => el.textContent = (displayName || "U").charAt(0).toUpperCase());
          localStorage.setItem("m2v_user", JSON.stringify({
            id: currentUser.id,
            displayName: displayName,
            email: currentUser.email,
          }));
          alert("Display name updated.");
        } else {
          const err = await res.json().catch(() => ({}));
          alert("Unable to update display name: " + (err.detail || "Request failed"));
        }
      } catch (err) {
        alert("Unable to update display name: " + err.message);
      }
    });
  }

  // 修改密码弹窗交互
  const btnChangePassword = $("#btn-change-password");
  const pwdOverlay = $("#change-password-overlay");
  const pwdForm = $("#change-password-form");
  const pwdCancel = $("#change-pwd-cancel");
  const pwdError = $("#change-pwd-error");

  function closeChangePasswordModal() {
    if (pwdOverlay) pwdOverlay.style.display = "none";
    if (pwdForm) pwdForm.reset();
    if (pwdError) pwdError.textContent = "";
  }

  if (btnChangePassword) {
    btnChangePassword.addEventListener("click", () => {
      const fbUser = typeof firebase !== "undefined" && firebase.auth ? firebase.auth().currentUser : null;
      const isPasswordUser = fbUser?.providerData?.some(p => p.providerId === "password");
      if (fbUser && !isPasswordUser) {
        alert("Your account is managed by Google sign-in. Password change is not applicable.");
        return;
      }
      if (pwdOverlay) {
        pwdOverlay.style.display = "flex";
        if (pwdError) pwdError.textContent = "";
        $("#change-pwd-current")?.focus();
      }
    });
  }

  if (pwdCancel) {
    pwdCancel.addEventListener("click", closeChangePasswordModal);
  }

  if (pwdOverlay) {
    pwdOverlay.addEventListener("click", (e) => {
      if (e.target === pwdOverlay) closeChangePasswordModal();
    });
  }

  if (pwdForm) {
    pwdForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (pwdError) pwdError.textContent = "";

      const currentPwd = $("#change-pwd-current")?.value || "";
      const newPwd = $("#change-pwd-new")?.value || "";
      const confirmPwd = $("#change-pwd-confirm")?.value || "";

      if (!currentPwd) {
        if (pwdError) pwdError.textContent = "Current password is required.";
        return;
      }
      if (!newPwd || newPwd.length < 8) {
        if (pwdError) pwdError.textContent = "New password must be at least 8 characters.";
        return;
      }
      if (newPwd !== confirmPwd) {
        if (pwdError) pwdError.textContent = "Passwords do not match.";
        return;
      }
      if (currentPwd === newPwd) {
        if (pwdError) pwdError.textContent = "New password must be different from current password.";
        return;
      }

      const submitBtn = $("#change-pwd-submit");
      if (submitBtn) submitBtn.disabled = true;

      try {
        if (!window.m2vAuth?.changePassword) throw new Error("Service is unavailable. Please refresh and try again.");
        await window.m2vAuth.changePassword(currentPwd, newPwd);
        closeChangePasswordModal();
        alert("Password updated successfully.");
      } catch (err) {
        if (pwdError) pwdError.textContent = window.m2vAuth?.errorMessage(err) || err.message;
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // 复制插件登录凭据 Token
  const btnCopyToken = $("#btn-copy-plugin-token");
  if (btnCopyToken) {
    btnCopyToken.addEventListener("click", async () => {
      const activeToken = token || localStorage.getItem("m2v_token");
      if (!activeToken) {
        alert("Sign in before copying your extension token.");
        return;
      }
      try {
        await navigator.clipboard.writeText(activeToken);
        const originalText = btnCopyToken.textContent;
        btnCopyToken.textContent = "✅ Token copied";
        setTimeout(() => {
          btnCopyToken.textContent = originalText;
        }, 2000);
      } catch (err) {
        prompt("Copy your token:", activeToken);
      }
    });
  }

  // If we already have a cached token, reveal app immediately and verify in background

  // Action code URL parameters (direct email verification or password reset links)
  let authMode = null;
  let oobCode = null;
  if (typeof window !== "undefined" && window.location?.search) {
    const urlParams = new URLSearchParams(window.location.search);
    authMode = urlParams.get("mode");
    oobCode = urlParams.get("oobCode");
    if (authMode && oobCode) {
      // 立即从地址栏移除敏感的 oobCode，防止通过 Referer 或浏览器历史泄露 (Fix Point 3)
      try { window.history?.replaceState?.({}, document.title, window.location.pathname); } catch (_) {}
    }
  }

  if (authMode === "resetPassword" && oobCode) {
    // 重置密码时先清理旧会话，避免旧会话污染 (Fix Point 4)
    await logout();
    if (!window.m2vAuth?.verifyPasswordResetCode) {
      showAuth();
      setAuthMessage("Password reset is unavailable. Please refresh.", "error");
      return;
    }
    try {
      const email = await window.m2vAuth.verifyPasswordResetCode(oobCode);
      activePasswordResetCode = oobCode;
      showAuth();
      $("#auth-title").textContent = "Reset your password";
      $("#auth-email").value = email;
      $("#auth-email").disabled = true;
      $("#auth-username").style.display = "none";
      $("#auth-password").value = "";
      $("#auth-password").placeholder = "New password (at least 8 characters)";
      $("#auth-password").autocomplete = "new-password";
      $("#auth-submit").textContent = "Save new password";
      if ($("#auth-reset-password")) $("#auth-reset-password").style.display = "none";
      $(".auth-switch").hidden = true;
      $(".google-auth-section").style.display = "none";
      return;
    } catch (err) {
      showAuth();
      setAuthMessage(window.m2vAuth?.errorMessage(err) || "Invalid or expired password reset link.", "error");
      return;
    }
  }

  // Firebase restores its session asynchronously; never trust an old cached ID token.
  if (window.m2vAuth?.ready) {
    await window.m2vAuth.ready;
  }

  // verifyEmail 在 await window.m2vAuth.ready 之后执行 (Fix Point 2)
  if (authMode === "verifyEmail" && oobCode) {
    try {
      if (window.m2vAuth?.applyActionCode) {
        await window.m2vAuth.applyActionCode(oobCode);
        if (typeof firebase !== "undefined" && firebase.auth) {
          await firebase.auth().currentUser?.reload?.();
          await firebase.auth().currentUser?.getIdToken?.(true);
        }
        setAuthMessage("Email verified successfully! You can now access your account.", "success");
      }
    } catch (err) {
      showAuth();
      setAuthMessage(window.m2vAuth?.errorMessage(err) || "Failed to verify email.", "error");
      return;
    }
  }

  let firebaseUser = typeof firebase !== "undefined" && firebase.auth ? firebase.auth().currentUser : null;
  if (firebaseUser && firebaseUser.emailVerified === false && typeof firebaseUser.reload === "function") {
    try {
      await firebaseUser.reload();
      firebaseUser = firebase.auth().currentUser;
    } catch (_) {}
  }
  if (firebaseUser?.emailVerified === false) {
    showEmailVerification(firebaseUser);
    return;
  }
  if (authProvider === "firebase") {
    token = await window.m2vAuth.getIdToken();
    if (token) localStorage.setItem("m2v_token", token);
    else localStorage.removeItem("m2v_token");
    syncAuthCookie(token);
  }

  // 已登录？
  if (token) {
    try {
      await loadUser();
      if (currentUser) {
        showApp();
        return;
      }
    } catch (e) { /* token 失效 */ }
  }

  showAuth();
});


// Durable video library. Request media only after a user clicks Preview/Download.
let exportPage = 1;
let exportSongFilter = null;
let exportSequence = 0;
let exportPreviewSequence = 0;
let renderJobsSequence = 0;
let renderJobsTimer;
async function loadRenderJobs() {
  const uid = currentUser?.id, sequence = ++renderJobsSequence;
  if (renderJobsTimer) clearTimeout(renderJobsTimer);
  if (!uid) return;
  try {
    const response = await api("/api/editor/render-jobs");
    if (currentUser?.id !== uid || sequence !== renderJobsSequence) return;
    if (!response.ok) throw Error("Unable to load render progress. Refresh to retry.");
    const data = await response.json();
    if (currentUser?.id !== uid || sequence !== renderJobsSequence) return;
    const rows = data.jobs || [];
    const active = rows.some(row => ["queued", "running", "uploading"].includes(row.status));
    const labels = {queued:"Queued",running:"Rendering",uploading:"Uploading",failed:"Failed",interrupted:"Interrupted"};
    $("#render-jobs-list").innerHTML = rows.map(row => {
      const retryable = ["failed", "interrupted"].includes(row.status);
      const percent = Math.max(0, Math.min(100, Number(row.progress) || 0));
      const cost = Math.max(0, Number(row.credit_cost) || 0);
      return `<article class="task-card"><strong>${escapeHtml(row.title || "Untitled")}</strong><p>${escapeHtml(labels[row.status] || row.status)} · ${percent}% · Attempt ${Number(row.attempt) || 1}</p><progress max="100" value="${percent}" aria-label="Render progress"></progress><p>${escapeHtml(row.error || row.message || "")}</p>${retryable ? `<div class="export-actions"><button class="btn btn-sm" data-render-job="${escapeHtml(row.id)}" data-render-cost="${cost}" data-render-action="retry">Retry rendering${cost ? ` · ${cost} credits` : " · Free"}</button><button class="btn btn-sm btn-outline" data-render-job="${escapeHtml(row.id)}" data-render-action="dismiss">Dismiss</button></div>` : ""}</article>`;
    }).join("");
    // Refresh the completed library too: a job may finish in another browser.
    if (loadRenderJobs.hadActive) { await loadExports(); await loadCredits(); }
    if (currentUser?.id !== uid || sequence !== renderJobsSequence) return;
    loadRenderJobs.hadActive = active;
    if (active) renderJobsTimer = setTimeout(() => { if (currentUser?.id === uid) loadRenderJobs(); }, 5000);
  } catch (error) {
    if (currentUser?.id === uid && sequence === renderJobsSequence) $("#render-jobs-list").textContent = error.message;
  }
}
async function handleRenderAction(button) {
  const uid = currentUser?.id, id = button.dataset.renderJob, retry = button.dataset.renderAction === "retry";
  button.disabled = true;
  try {
    const response = await api(`/api/editor/jobs/${encodeURIComponent(id)}${retry ? "/retry" : ""}`, {method:retry ? "POST" : "DELETE", ...(retry ? {json:{accepted_cost:Math.max(0, Number(button.dataset.renderCost) || 0)}} : {})});
    const data = await response.json();
    if (!response.ok) throw Error(data.detail || "Unable to update export job.");
    if (currentUser?.id !== uid) return;
    await loadRenderJobs();
    if (retry) await loadExports();
    if (retry) await loadCredits();
  } catch (error) {
    if (currentUser?.id === uid) $("#exports-status").textContent = error.message;
  } finally { button.disabled = false; }
}
async function trackImportedVideo(jobId) {
  const uid = currentUser?.id;
  if (!uid) return;
  try {
    const response = await api(`/api/editor/jobs/${encodeURIComponent(jobId)}`);
    if (currentUser?.id !== uid) return;
    if (!response.ok) throw Error(`Unable to check video export (HTTP ${response.status}).`);
    const job = await response.json();
    if (currentUser?.id !== uid) return;
    if (job.status === "completed") {
      showStatus("Video ready. Download it from My Exports.");
      await loadExports(1);
      return;
    }
    if (job.status === "failed") throw Error(job.error || "Video rendering failed. Your saved alignment is unchanged.");
    setTimeout(() => { if (currentUser?.id === uid) trackImportedVideo(jobId); }, 3000);
  } catch (error) {
    if (currentUser?.id === uid) showStatus(error.message, true);
  }
}
let currentPreviewExportId = null;
let lastLoadedExports = new Map();

function formatDuration(sec) {
  if (!sec || isNaN(sec)) return "";
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem}`;
}

function closeExportPreview() {
  exportPreviewSequence++;
  currentPreviewExportId = null;
  const video = $("#export-preview-video");
  video?.pause?.(); video?.removeAttribute?.("src"); video?.load?.();
  if ($("#exports-preview")) $("#exports-preview").hidden = true;
}
async function loadExports(page = exportPage) {
  const sequence = ++exportSequence, uid = currentUser?.id;
  if (!uid || !$("#exports-list")) return;
  $("#exports-status").textContent = "Loading exports…";
  try {
    const filter = exportSongFilter?.length ? '&task_ids='+encodeURIComponent(exportSongFilter.join(',')) : '';
    const response = await api(`/api/exports?page=${page}&page_size=20${filter}`);
    if (!response.ok) throw Error(`Unable to load exports (HTTP ${response.status}).`);
    const data = await response.json();
    if (sequence !== exportSequence || currentUser?.id !== uid) return;
    exportPage = page;
    const rows = data.exports || [];
    lastLoadedExports = new Map(rows.map(r => [r.id, r]));
    $("#exports-list").innerHTML = rows.map(item => {
      const detail = item.details || {}, size = detail.size_bytes ? (detail.size_bytes < 1048576 ? Math.max(1, Math.round(detail.size_bytes / 1024)) + " KB" : (detail.size_bytes / 1048576).toFixed(1) + " MB") : "";
      const resolution = detail.resolution?.every(Boolean) ? detail.resolution.join(" × ") : "";
      const resPill = detail.resolution ? (detail.resolution[1] >= 1080 || detail.resolution[0] >= 1080 ? "1080p HD" : "720p") : "HD";
      const durationSec = Number(detail.duration) || 0;
      const durationFormatted = durationSec ? formatDuration(durationSec) : "";
      const kindLabel = ({lyric:"Lyric Video",poster:"Motion Studio",rhythm:"Rhythm Studio"})[item.kind] || "Video";
      const meta = [detail.recovered ? "Recovered" : "", kindLabel, resolution, durationSec ? durationSec.toFixed(1) + "s" : "", size, new Date(item.created_at).toLocaleString()].filter(Boolean).join(" · ");
      const safeTitle = escapeHtml(item.title || "Untitled");
      const gradientClass = item.kind === 'poster' ? 'gradient-poster' : item.kind === 'rhythm' ? 'gradient-rhythm' : 'gradient-lyric';

      return `<article class="task-card yt-video-card" data-export-id="${escapeHtml(item.id)}">
        <div class="yt-thumb-box" data-export="${escapeHtml(item.id)}" data-export-action="preview" role="button" tabindex="0" title="Click to preview video">
          <div class="yt-thumb-gradient ${gradientClass}">
            <div class="yt-thumb-art">
              <svg viewBox="0 0 48 48" class="yt-vinyl-svg" fill="none" stroke="currentColor">
                <circle cx="24" cy="24" r="21" stroke="rgba(255,255,255,0.25)" stroke-width="2"/>
                <circle cx="24" cy="24" r="14" stroke="rgba(255,255,255,0.2)" stroke-width="1.5"/>
                <circle cx="24" cy="24" r="7" stroke="rgba(255,255,255,0.4)" fill="rgba(255,255,255,0.1)"/>
                <circle cx="24" cy="24" r="2.5" fill="currentColor"/>
              </svg>
            </div>
            <div class="yt-play-hover-btn" aria-hidden="true">▶</div>
          </div>
          <span class="yt-badge-res">${resPill}</span>
          <span class="yt-badge-kind">${kindLabel}</span>
          ${durationFormatted ? `<span class="yt-badge-duration">${durationFormatted}</span>` : ""}
        </div>
        <div class="yt-card-info">
          <strong class="yt-card-title" title="${safeTitle}">${safeTitle}</strong>
          <p class="yt-card-meta">${escapeHtml(meta)}</p>
          <div class="export-actions yt-card-actions">
            <button class="btn btn-sm btn-yt-preview" data-export="${escapeHtml(item.id)}" data-export-action="preview">Preview</button>
            <button class="btn btn-sm btn-yt-download" data-export="${escapeHtml(item.id)}" data-export-action="download">Download MP4</button>
            <button class="btn btn-sm btn-outline btn-yt-delete" data-export="${escapeHtml(item.id)}" data-export-action="delete" title="Delete video">Delete video</button>
          </div>
        </div>
      </article>`;
    }).join("");
    if ($("#exports-clear-filter")) $("#exports-clear-filter").hidden = !exportSongFilter;
    $("#exports-status").textContent = data.total ? `${data.total} exports · Preview loads only when requested.` : "No exports yet. Export from Lyric Editor or Motion Studio, or find earlier exports.";
    $("#exports-page").textContent = `Page ${page}`;
    $("#exports-prev").disabled = page <= 1;
    $("#exports-next").disabled = page * 20 >= data.total;
  } catch (error) {
    if (sequence === exportSequence && currentUser?.id === uid) $("#exports-status").textContent = error.message;
  }
}
async function handleExportAction(button) {
  const id = button.dataset.export, action = button.dataset.exportAction, uid = currentUser?.id;
  const previewSequence = action === "preview" ? ++exportPreviewSequence : null;
  button.disabled = true;
  try {
    if (action === "delete") {
      if (!confirm("Delete this exported video? Your song and lyric alignment will be kept.")) return;
      const response = await api(`/api/exports/${id}`, {method:"DELETE"});
      if (!response.ok) throw Error("Unable to delete video. Please retry.");
      if (currentUser?.id !== uid) return;
      closeExportPreview();
      await loadExports(1);
      return;
    }
    const response = await api(`/api/exports/${id}/access?preview=${action === "preview"}`);
    const data = await response.json();
    if (!response.ok) throw Error(data.detail || "Unable to access video.");
    if (currentUser?.id !== uid) return;
    const url = data.url.startsWith("/") ? API + data.url : data.url;
    if (action === "preview") {
      if (previewSequence !== exportPreviewSequence) return;
      currentPreviewExportId = id;
      const item = lastLoadedExports.get(id);
      if ($("#export-preview-title")) $("#export-preview-title").textContent = item?.title || "Video Preview";
      if ($("#export-preview-meta") && item) {
        const detail = item.details || {};
        const size = detail.size_bytes ? (detail.size_bytes < 1048576 ? Math.max(1, Math.round(detail.size_bytes / 1024)) + " KB" : (detail.size_bytes / 1048576).toFixed(1) + " MB") : "";
        const resolution = detail.resolution?.every(Boolean) ? detail.resolution.join(" × ") : "";
        const duration = detail.duration ? Number(detail.duration).toFixed(1) + "s" : "";
        $("#export-preview-meta").textContent = [({lyric:"Lyric Video",poster:"Motion Studio",rhythm:"Rhythm Studio"})[item.kind] || "Video", resolution, duration, size].filter(Boolean).join(" · ");
      }
      const dlBtn = $("#btn-preview-download");
      if (dlBtn) {
        if (!dlBtn.dataset) dlBtn.dataset = {};
        dlBtn.dataset.export = id;
        dlBtn.setAttribute?.("data-export", id);
      }
      if ($("#exports-preview")) $("#exports-preview").hidden = false;
      const video = $("#export-preview-video");
      if (video) video.src = url;
      video?.play?.()?.catch?.(() => {});
    } else {
      const link = document.createElement("a"); link.href = url; link.download = data.filename;
      document.body.appendChild(link); link.click(); link.remove();
    }
  } catch (error) {
    if (currentUser?.id === uid && (previewSequence === null || previewSequence === exportPreviewSequence)) $("#exports-status").textContent = error.message;
  } finally { button.disabled = false; }
}
function initExportLibrary() {
  $("#exports-clear-filter")?.addEventListener("click",()=>{exportSongFilter=null;loadExports(1);});
  $("#btn-refresh-exports")?.addEventListener("click", () => { loadExports(); loadRenderJobs(); });
  $("#render-jobs-list")?.addEventListener("click", event => {
    const button = event.target.closest("button[data-render-action]");
    if (button) void handleRenderAction(button);
  });
  $("#exports-prev")?.addEventListener("click", () => loadExports(exportPage - 1));
  $("#exports-next")?.addEventListener("click", () => loadExports(exportPage + 1));
  $("#btn-close-export-preview")?.addEventListener("click", closeExportPreview);
  $("#exports-preview")?.addEventListener("click", event => {
    if (event.target === $("#exports-preview")) closeExportPreview();
  });
  window.addEventListener?.("keydown", event => {
    if (event.key === "Escape" && !$("#exports-preview")?.hidden) closeExportPreview();
  });
  $("#btn-preview-download")?.addEventListener("click", () => {
    const id = $("#btn-preview-download")?.dataset.export || currentPreviewExportId;
    if (id) void handleExportAction({dataset: {export: id, exportAction: "download"}});
  });
  $("#exports-list")?.addEventListener("click", event => {
    const button = event.target.closest("button[data-export-action]") || event.target.closest(".yt-thumb-box[data-export-action]");
    if (button) void handleExportAction(button);
  });
  $("#btn-discover-exports")?.addEventListener("click", async event => {
    const button = event.currentTarget, uid = currentUser?.id;
    button.disabled = true; $("#exports-status").textContent = "Looking for earlier exports…";
    try {
      const response = await api("/api/exports/discover", {method:"POST"});
      if (!response.ok) throw Error("Recovery scan failed. Please retry.");
      const data = await response.json();
      if (currentUser?.id !== uid) return;
      await loadExports(1);
      $("#exports-status").textContent = `${data.added} earlier exports found. ${data.message}`;
    } catch(error) { if(currentUser?.id === uid) $("#exports-status").textContent = error.message; }
    finally {button.disabled = false;}
  });
}

let creditPage = 1;
let creditSequence = 0;
let creditExpiryTimer = null;
function creditRate(value) {
  return Number.isSafeInteger(value) && value >= 0 ? `${value} ${value === 1 ? 'credit' : 'credits'}` : 'Unavailable';
}
function renderCreditOverview(data) {
  const amount = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '—';
  for (const [id, value] of [
    ['#stat-val-available', data?.available],
    ['#stat-val-monthly', data?.wallet?.subscription_available],
    ['#stat-val-permanent', data?.wallet?.permanent_available]
  ]) if ($(id)) $(id).textContent = amount(value);
  const pricing = data?.pricing;
  const motionRates = [pricing?.motion_export, pricing?.motion_webcodecs];
  let motion = 'Unavailable';
  if (motionRates.every(value => Number.isSafeInteger(value) && value >= 0)) {
    motion = motionRates[0] === motionRates[1] ? creditRate(motionRates[0]) : `${Math.min(...motionRates)}–${Math.max(...motionRates)} credits`;
  }
  for (const [id, text] of [
    ['#stat-val-alignment-cost', creditRate(pricing?.alignment)],
    ['#stat-val-motion-cost', motion]
  ]) if ($(id)) $(id).textContent = text;
  const isZh = window.currentLocale === 'zh';
  if ($('#credit-pricing')) $('#credit-pricing').textContent = pricing
    ? (isZh
        ? `歌词对齐：每首歌 ${creditRate(pricing.alignment)}（含人声分离与逐字对齐）。视频导出：每首歌 ${motion} 单曲买断（解锁后该歌曲所有画幅与片段不限次免费本地导出，云端渲染按次计费）。复用未修改对齐与下载历史视频完全免费。`
        : `Lyrics alignment: ${creditRate(pricing.alignment)} per song (includes vocal separation & word-level timing). Video export: ${motion} per song one-time buyout (unlimited free browser exports across all formats & clips once unlocked; cloud rendering billed separately). Reusing existing alignment and downloading videos are always free.`)
    : 'Usage costs are unavailable. Refresh before starting a new task.';
}

async function loadCredits(page = creditPage) {
  const uid = currentUser?.id, sequence = ++creditSequence;
  if (!uid) return;
  try {
    const response = await api(`/api/credits?page=${page}&page_size=20`);
    if (!response.ok) throw Error(`Unable to load credit history (HTTP ${response.status}).`);
    const data = await response.json();
    if (currentUser?.id !== uid || sequence !== creditSequence) return;
    creditPage = page;
    renderCreditOverview(data);
    const available = Number(data.available) || 0, reserved = Number(data.reserved) || 0;
    $("#credit-summary").textContent = `${available} available · ${reserved} reserved. Failed tasks return unused, unexpired credits.`;
    $("#user-credits").textContent = `${available} available`;
    if ($("#sidebar-credits-num")) $("#sidebar-credits-num").textContent = available.toLocaleString();
    if ($("#stat-val-available")) $("#stat-val-available").textContent = available.toLocaleString();
    if ($("#sidebar-credits-fill")) {
      const pct = Math.min(100, Math.max(0, Math.round((available / 3000) * 100)));
      $("#sidebar-credits-fill").style.width = pct + "%";
    }
    if (creditExpiryTimer) clearTimeout(creditExpiryTimer);
    creditExpiryTimer = null;
    if (data.monthly_quota?.eligible && !data.monthly_quota?.claimed) {
      try {
        const claimRes = await api('/api/credits/claim-monthly-quota', {method: 'POST'});
        if (claimRes.ok) {
          const claimed = await claimRes.json();
          if (claimed.granted) return loadCredits(page);
        }
      } catch (e) { console.debug("Monthly quota auto-claim skipped", e); }
    }
    if (data.wallet) {
      if (data.wallet.next_expiry) {
        const delay = Math.min(86400000, Math.max(500, new Date(data.wallet.next_expiry).getTime() - Date.now() + 250));
        creditExpiryTimer = setTimeout(() => { if (currentUser?.id === uid) void loadCredits(); }, delay);
      }
      const expiry = data.wallet.next_expiry ? ` · Next expiry: ${new Date(data.wallet.next_expiry).toLocaleString()}` : "";
      $("#credit-summary").textContent += ` Monthly: ${data.wallet.subscription_available} · Permanent: ${data.wallet.permanent_available}${expiry}. Monthly credits are used first; permanent credits never expire.`;
      if ($("#stat-val-monthly")) $("#stat-val-monthly").textContent = Number(data.wallet.subscription_available || 0).toLocaleString();
      if ($("#stat-val-permanent")) $("#stat-val-permanent").textContent = Number(data.wallet.permanent_available || 0).toLocaleString();
    }
    const labels = {opening:"Starting balance",reserve:"Reserved",settle:"Completed",release:"Returned",grant:"Added"};
    const entries = data.entries || [];
    $("#credit-history").innerHTML = entries.length ? `<div class="credit-table-wrap"><table class="credit-table"><thead><tr><th>Date</th><th>Activity</th><th>Credits</th><th>Available after</th></tr></thead><tbody>${entries.map(row => `<tr><td>${escapeHtml(new Date(row.created_at).toLocaleString())}</td><td><span class="credit-badge badge-${escapeHtml(row.event || 'default')}">${escapeHtml(row.description || labels[row.event] || row.event)}</span></td><td><span class="${Number(row.amount) > 0 ? 'delta-pos' : Number(row.amount) < 0 ? 'delta-neg' : 'delta-zero'}">${row.event === "settle" ? "—" : (Number(row.amount)>0 ? "+" : "")+(Number(row.amount)||0)}</span></td><td><strong>${Number(row.balance_after)||0}</strong></td></tr>`).join("")}</tbody></table></div>` : "No credit activity yet.";
    $("#credits-page").textContent = `Page ${page}`;
    $("#credits-prev").disabled = page <= 1;
    $("#credits-next").disabled = page * 20 >= (data.total || 0);
  } catch (error) {
    if (currentUser?.id === uid && sequence === creditSequence) { renderCreditOverview(null); $("#credit-summary").textContent = error.message; }
  }
}
// Called only after StudioAdapter validates the sending frame and navigation.
window.m2vRefreshExportState = async () => {
  if (!currentUser?.id) return;
  await Promise.allSettled([loadCredits(1), loadExports()]);
};
function initCredits() {
  $("#btn-refresh-credits")?.addEventListener("click", () => loadCredits());
  $("#credits-prev")?.addEventListener("click", () => loadCredits(creditPage-1));
  $("#credits-next")?.addEventListener("click", () => loadCredits(creditPage+1));
}
