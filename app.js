
/* SmartChat Web Beta - compatible envelope v1 + RSA PEM diagnostics */

const ENDPOINT = "https://fra.cloud.appwrite.io/v1";
const PROJECT_ID = "6af1ba51001c97f4d664";
const FUNCTION_ID = "6af1fc410035074cc098";

const { Client, Account } = Appwrite;
const client = new Client().setEndpoint(ENDPOINT).setProject(PROJECT_ID);
const account = new Account(client);

const $ = id => document.getElementById(id);

let userId = "", myName = "", myUsername = "";
let privateKey = null, publicKey = null;
let currentChat = null, chats = [];
let refreshHandle = null, presenceHandle = null, chatRefreshHandle = null;

function toast(message){
  const el = $("toast");
  el.textContent = message;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 3200);
}

function setStatus(s){
  $("connection").textContent = s;
}

function b64(bytes){
  return forge.util.encode64(bytes);
}

function unb64(s){
  return forge.util.decode64(s);
}

function pemToDer(pem){
  return forge.util.decode64(
    pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, "")
  );
}

function keyStoreKey(){
  return "smartchat_web_key_v1_" + userId;
}

function loadKeys(){
  const raw = localStorage.getItem(keyStoreKey());

  if(raw){
    const o = JSON.parse(raw);
    privateKey = forge.pki.privateKeyFromPem(o.privateKey);
    publicKey = forge.pki.publicKeyFromPem(o.publicKey);
    return;
  }

  const pair = forge.pki.rsa.generateKeyPair({
    bits: 2048,
    e: 0x10001
  });

  privateKey = pair.privateKey;
  publicKey = pair.publicKey;

  const pubPem = forge.pki.publicKeyToPem(publicKey);
  const privPem = forge.pki.privateKeyToPem(privateKey);

  localStorage.setItem(
    keyStoreKey(),
    JSON.stringify({
      privateKey: privPem,
      publicKey: pubPem
    })
  );
}

async function backend(payload){
  const token = await account.createJWT();

  const response = await fetch(
    `${ENDPOINT}/functions/${FUNCTION_ID}/executions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Appwrite-Project": PROJECT_ID,
        "X-Appwrite-JWT": token.jwt
      },
      body: JSON.stringify({
        body: JSON.stringify(payload),
        async: false,
        path: "/",
        method: "POST"
      })
    }
  );

  const execution = await response.json();

  if(!response.ok){
    throw new Error(
      execution.message || `Function HTTP ${response.status}`
    );
  }

  const status = Number(execution.responseStatusCode || 200);

  let body = {};
  try {
    body = JSON.parse(execution.responseBody || "{}");
  } catch(e) {
    console.error("[SmartChat] Backend-Antwort ist kein JSON:", e);
  }

  if(status < 200 || status >= 300 || body.ok === false){
    throw new Error(body.message || `Backend HTTP ${status}`);
  }

  return body;
}

async function ensureSession(){
  try {
    const a = await account.get();
    userId = a.$id;
  } catch(e) {
    if(e.code !== 401 && e.code !== 404) throw e;

    const a = await account.createAnonymousSession();
    userId = a.userId || a.$id;
  }
}

function validUsername(s){
  return /^[a-z0-9_]{3,20}$/.test(s);
}

async function start(){
  $("startBtn").disabled = true;
  $("loading").classList.remove("hidden");

  try {
    myName = $("displayName").value.trim();
    myUsername = $("username").value.trim().toLowerCase();

    if(myName.length < 2 || myName.length > 60){
      throw new Error("Der Anzeigename muss 2 bis 60 Zeichen haben.");
    }

    if(!validUsername(myUsername)){
      throw new Error("Benutzername: 3–20 Zeichen, nur a–z, 0–9 und _.");
    }

    await ensureSession();

    await backend({
      action: "sync_profile",
      name: myName,
      username: myUsername
    });

    loadKeys();

    await backend({
      action: "publish_public_key",
      public_key: forge.pki.publicKeyToPem(publicKey)
    });

    localStorage.setItem(
      "smartchat_web_profile",
      JSON.stringify({
        name: myName,
        username: myUsername
      })
    );

    await enterApp();

  } catch(e) {
    toast(e.message || String(e));
    $("startBtn").disabled = false;

  } finally {
    $("loading").classList.add("hidden");
  }
}

async function resume(){
  try {
    const a = await account.get();
    userId = a.$id;

    const profile = JSON.parse(
      localStorage.getItem("smartchat_web_profile") || "null"
    );

    if(!profile){
      setStatus("Bitte anmelden");
      return;
    }

    myName = profile.name;
    myUsername = profile.username;

    loadKeys();

    await backend({
      action: "publish_public_key",
      public_key: forge.pki.publicKeyToPem(publicKey)
    });

    await enterApp();

  } catch(e) {
    console.error("SmartChat resume failed:", e);
    setStatus("Verbindungsfehler: " + (e.message || String(e)));
  }
}

async function refreshPresence(){
  try {
    await backend({ action: "presence_ping" });
    setStatus("Verbunden · Online");

  } catch(e) {
    console.warn("Presence ping failed:", e);
    setStatus("Verbindung gestört");
  }
}

async function enterApp(){
  setStatus("Verbunden");

  $("loginView").classList.add("hidden");
  $("appView").classList.remove("hidden");

  $("myProfile").textContent = `${myName} · @${myUsername}`;

  await loadChats();
  await loadInvites();
  await refreshPresence();

  if(presenceHandle) clearInterval(presenceHandle);

  presenceHandle = setInterval(refreshPresence, 30000);

  if(chatRefreshHandle) clearInterval(chatRefreshHandle);

  chatRefreshHandle = setInterval(
    () => loadChats().catch(e => console.warn("Chat list refresh failed:", e)),
    10000
  );
}

async function loadChats(){
  const r = await backend({ action: "get_private_chats" });
  chats = r.chats || [];

  const host = $("chatList");
  host.innerHTML = "";

  if(!chats.length){
    host.innerHTML =
      '<p class="muted pad">Noch keine Chats. Suche Freunde, um loszulegen.</p>';
    return;
  }

  chats.forEach(c => {
    const el = document.createElement("div");

    el.className =
      "chat-item" +
      (currentChat?.chat_id === c.chat_id ? " active" : "");

    el.innerHTML =
      `<div class="avatar">${escapeHtml((c.name || "?").slice(0,1).toUpperCase())}</div>` +
      `<div><b>${escapeHtml(c.name)}</b>` +
      `<small>@${escapeHtml(c.username || "")}</small></div>`;

    el.onclick = () => openChat(c);

    host.appendChild(el);
  });
}

function escapeHtml(s){
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function bytesFromB64(s){
  return unb64(s);
}

function rsaWrap(aesKey, recipientPublicKey){
  const md = forge.md.sha256.create();

  return recipientPublicKey.encrypt(
    aesKey,
    "RSA-OAEP",
    {
      md,
      mgf1: {
        md: forge.md.sha1.create()
      }
    }
  );
}

function rsaUnwrap(wrapped){
  return privateKey.decrypt(
    wrapped,
    "RSA-OAEP",
    {
      md: forge.md.sha256.create(),
      mgf1: {
        md: forge.md.sha1.create()
      }
    }
  );
}

/*
 * Extrahiert einen öffentlichen Schlüssel aus verschiedenen
 * Antwortformaten. Der Schlüssel selbst wird nicht protokolliert.
 */
function parseRecipientPublicKey(value){

  if(value && typeof value === "object"){
    value =
      value.public_key ||
      value.publicKey ||
      value.key ||
      value.data?.public_key ||
      value.data?.publicKey ||
      "";
  }

  if(typeof value !== "string" || !value.trim()){
    throw new Error("Öffentlicher Schlüssel fehlt (get_public_key).");
  }

  let raw = value.trim();

  raw = raw
    .replace(/^["']|["']$/g, "")
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\n")
    .replace(/\r/g, "\n");

  if(raw.startsWith("{")){
    try {
      const parsed = JSON.parse(raw);

      raw = String(
        parsed.public_key ||
        parsed.publicKey ||
        parsed.key ||
        ""
      );
    } catch(e) {
      console.warn("[SmartChat] Schlüssel-JSON konnte nicht gelesen werden.");
    }
  }

  raw = raw.trim();

  if(raw.includes("-----BEGIN")){

    const match = raw.match(
      /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/
    );

    if(!match){
      throw new Error("Beschädigter PEM-Block: BEGIN/END passen nicht.");
    }

    const label = match[1];
    const body = match[2];

    const normalized =
      `-----BEGIN ${label}-----\n` +
      body.replace(/\s/g, "").match(/.{1,64}/g)?.join("\n") +
      `\n-----END ${label}-----\n`;

    try {
      return forge.pki.publicKeyFromPem(normalized);
    } catch(firstError) {
      console.warn(
        "[SmartChat] PEM direkt nicht lesbar:",
        firstError.message
      );
    }

    raw = body;
  }

  const compact = raw
    .replace(/[\s"'`]/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  if(
    !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) ||
    compact.length < 100
  ){
    throw new Error(
      "Öffentlicher Schlüssel ist weder gültiges PEM noch Base64-DER."
    );
  }

  const lines = (compact.match(/.{1,64}/g) || []).join("\n");

  const candidates = [
    "-----BEGIN PUBLIC KEY-----\n" +
    lines +
    "\n-----END PUBLIC KEY-----\n",

    "-----BEGIN RSA PUBLIC KEY-----\n" +
    lines +
    "\n-----END RSA PUBLIC KEY-----\n"
  ];

  let lastError = null;

  for(const pem of candidates){
    try {
      return forge.pki.publicKeyFromPem(pem);
    } catch(e) {
      lastError = e;
    }
  }

  throw new Error(
    "RSA-Schlüssel konnte nicht gelesen werden (X.509/PKCS#1): " +
    (lastError?.message || "unbekanntes Format")
  );
}

function encryptEnvelope(message, chatId, recipientId, recipientPem){

  const recipient = parseRecipientPublicKey(recipientPem);
  const own = publicKey;

  const aesKey = forge.random.getBytesSync(32);
  const iv = forge.random.getBytesSync(12);

  const cipher = forge.cipher.createCipher("AES-GCM", aesKey);

  const aad = forge.util.encodeUtf8(
    `smartchat|1|${chatId}|${userId}`
  );

  cipher.start({
    iv,
    additionalData: aad,
    tagLength: 128
  });

  cipher.update(
    forge.util.createBuffer(forge.util.encodeUtf8(message))
  );

  if(!cipher.finish()){
    throw new Error("Nachricht konnte nicht verschlüsselt werden.");
  }

  const keys = {};

  keys[userId] = b64(rsaWrap(aesKey, own));
  keys[recipientId] = b64(rsaWrap(aesKey, recipient));

  return JSON.stringify({
    version: 1,
    chat_id: chatId,
    sender_id: userId,
    keys,
    iv: b64(iv),
    ciphertext: b64(
      cipher.output.getBytes() + cipher.mode.tag.getBytes()
    )
  });
}

function decryptEnvelope(stored, expectedChat){

  const e = JSON.parse(stored);

  if(e.version !== 1 || e.chat_id !== expectedChat){
    throw new Error("Unbekanntes Nachrichtenformat.");
  }

  const wrapped = e.keys?.[userId];

  if(!wrapped){
    throw new Error("Kein Schlüssel für dieses Browser-Gerät.");
  }

  const aesKey = rsaUnwrap(unb64(wrapped));

  const all = unb64(e.ciphertext);

  if(all.length < 16){
    throw new Error("Nachricht beschädigt.");
  }

  const data = all.slice(0, -16);
  const tag = all.slice(-16);

  const decipher = forge.cipher.createDecipher("AES-GCM", aesKey);

  decipher.start({
    iv: unb64(e.iv),
    additionalData: forge.util.encodeUtf8(
      `smartchat|1|${expectedChat}|${e.sender_id}`
    ),
    tagLength: 128,
    tag: forge.util.createBuffer(tag)
  });

  decipher.update(forge.util.createBuffer(data));

  if(!decipher.finish()){
    throw new Error("Authentifizierung fehlgeschlagen.");
  }

  return forge.util.decodeUtf8(decipher.output);
}

async function openChat(c){
  currentChat = c;

  $("welcome").classList.add("hidden");
  $("chatView").classList.remove("hidden");
  $("appView").classList.add("chat-open");

  $("chatName").textContent = c.name;
  $("chatUsername").textContent = "@" + c.username;

  await loadMessages();

  if(refreshHandle) clearInterval(refreshHandle);

  refreshHandle = setInterval(
    () => loadMessages().catch(() => {}),
    5000
  );

  await loadChats();
}

async function loadMessages(){

  if(!currentChat) return;

  const r = await backend({
    action: "get_messages",
    chat_id: currentChat.chat_id
  });

  const host = $("messages");

  const atBottom =
    host.scrollHeight - host.scrollTop - host.clientHeight < 80;

  host.innerHTML = "";

  for(const m of (r.messages || [])){

    let content = "[Nachricht konnte nicht entschlüsselt werden]";

    try {
      content = decryptEnvelope(
        m.encrypted_content,
        currentChat.chat_id
      );
    } catch(err) {
      console.warn("Decrypt:", err);
    }

    const el = document.createElement("div");

    el.className =
      "bubble" + (m.sender_id === userId ? " mine" : "");

    const time = m.sent_at
      ? new Date(m.sent_at).toLocaleTimeString(
          [],
          { hour: "2-digit", minute: "2-digit" }
        )
      : "";

    el.innerHTML =
      `${escapeHtml(content)}<time>${escapeHtml(time)}</time>`;

    host.appendChild(el);
  }

  if(atBottom){
    host.scrollTop = host.scrollHeight;
  }
}

/*
 * Diagnose für den PEM-Fehler.
 * Protokolliert nur Metadaten, niemals den Schlüsselinhalt.
 */
async function sendMessage(text){

  if(!currentChat){
    throw new Error("Kein Chat geöffnet.");
  }

  const key = await backend({
    action: "get_public_key",
    user_id:
      currentChat.user_id ||
      currentChat.other_user_id ||
      currentChat.friend_id ||
      "",
    chat_id: currentChat.chat_id
  });

  console.group("[SmartChat] RSA-Diagnose");

  console.info("Antwortfelder:", Object.keys(key || {}));

  console.info("Antworttyp:", typeof key);

  console.info("Chat-ID vorhanden:", !!currentChat.chat_id);

  console.info("Schlüsseltyp:", typeof key?.public_key);

  console.info(
    "Schlüssellänge:",
    typeof key?.public_key === "string"
      ? key.public_key.length
      : "kein Text"
  );

  console.info(
    "PEM-Kopf:",
    typeof key?.public_key === "string"
      ? (key.public_key.match(/-----BEGIN [^-]+-----/)?.[0] || "Kein PEM-Kopf")
      : "Kein Text"
  );

  console.info("Empfänger-ID vorhanden:", !!key?.user_id);

  console.groupEnd();

  const recipientId = key?.user_id;

  if(!recipientId){
    throw new Error("Chatpartner-ID fehlt.");
  }

  let encrypted;

  try {
    encrypted = encryptEnvelope(
      text,
      currentChat.chat_id,
      recipientId,
      key.public_key
    );

  } catch(err) {

    console.error(
      "[SmartChat] RSA-Verschlüsselung fehlgeschlagen:",
      err
    );

    throw new Error("RSA-Schlüsselfehler: " + err.message);
  }

  await backend({
    action: "send_message",
    chat_id: currentChat.chat_id,
    encrypted_content: encrypted
  });

  await loadMessages();
}

async function searchUsers(term){

  if(term.trim().length < 2){
    $("searchResults").innerHTML =
      '<p class="muted">Mindestens 2 Zeichen eingeben.</p>';
    return;
  }

  const r = await backend({
    action: "search_users",
    query: term.trim()
  });

  const host = $("searchResults");
  host.innerHTML = "";

  if(!r.users?.length){
    host.innerHTML =
      '<p class="muted">Keine passenden Nutzer gefunden.</p>';
    return;
  }

  r.users.forEach(u => {

    const el = document.createElement("div");
    el.className = "result";

    el.innerHTML =
      `<div class="avatar">${escapeHtml((u.name || "?")[0].toUpperCase())}</div>` +
      `<div class="grow"><b>${escapeHtml(u.name)}</b>` +
      `<small>@${escapeHtml(u.username)}</small></div>` +
      `<button>Einladen</button>`;

    el.querySelector("button").onclick = async () => {

      try {
        await backend({
          action: "send_invitation",
          invitee_id: u.user_id
        });

        toast("Einladung gesendet.");

        el.querySelector("button").disabled = true;
        el.querySelector("button").textContent = "Gesendet";

      } catch(e) {
        toast(e.message);
      }
    };

    host.appendChild(el);
  });
}

async function loadInvites(){

  try {
    const r = await backend({ action: "get_invitations" });

    $("inviteCount").textContent =
      r.invitations?.length
        ? `(${r.invitations.length})`
        : "";

  } catch(e) {
    console.warn(e);
  }
}

async function showInvites(){

  const r = await backend({ action: "get_invitations" });
  const host = $("inviteResults");

  host.innerHTML = "";

  if(!r.invitations?.length){
    host.innerHTML =
      '<p class="muted">Keine offenen Einladungen.</p>';
  }

  (r.invitations || []).forEach(i => {

    const el = document.createElement("div");
    el.className = "result";

    el.innerHTML =
      `<div class="grow"><b>${escapeHtml(i.inviter_name)}</b>` +
      `<small>@${escapeHtml(i.inviter_username)}</small></div>` +
      `<button class="accept">Annehmen</button>` +
      `<button class="decline">Ablehnen</button>`;

    el.querySelector(".accept").onclick = () => respond(i, true);
    el.querySelector(".decline").onclick = () => respond(i, false);

    host.appendChild(el);
  });

  $("inviteDialog").showModal();
}

async function respond(i, accept){

  try {
    await backend({
      action: "respond_invitation",
      invitation_id: i.invitation_id,
      accept
    });

    toast(accept ? "Freund hinzugefügt." : "Einladung abgelehnt.");

    await loadChats();
    await loadInvites();
    await showInvites();

  } catch(e) {
    toast(e.message);
  }
}

$("startBtn").onclick = start;

$("newChatBtn").onclick =
$("friendsBtn").onclick = () => $("searchDialog").showModal();

$("invitesBtn").onclick = showInvites;

document.querySelectorAll(".closeDialog").forEach(b => {
  b.onclick = () => b.closest("dialog").close();
});

$("searchInput").addEventListener("input", e => {
  clearTimeout(window.searchTimer);

  window.searchTimer = setTimeout(
    () => searchUsers(e.target.value).catch(err => toast(err.message)),
    350
  );
});

$("sendForm").onsubmit = async e => {

  e.preventDefault();

  const input = $("messageInput");
  const value = input.value.trim();

  if(!value) return;

  input.value = "";

  try {
    await sendMessage(value);

  } catch(err) {
    toast(err.message);
    input.value = value;
  }
};

$("backBtn").onclick = () => {

  $("appView").classList.remove("chat-open");
  $("chatView").classList.add("hidden");
  $("welcome").classList.remove("hidden");

  currentChat = null;

  if(refreshHandle) clearInterval(refreshHandle);
};

$("logoutBtn").onclick = async () => {

  try {
    await backend({ action: "presence_offline" });
  } catch(e) {}

  try {
    await account.deleteSession("current");
  } catch(e) {}

  localStorage.removeItem("smartchat_web_profile");

  location.reload();
};

window.addEventListener("pagehide", () => {

  if(presenceHandle) clearInterval(presenceHandle);
  if(chatRefreshHandle) clearInterval(chatRefreshHandle);
});

resume();
